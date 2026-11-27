import { L3CODE_CONNECT_PAIR_PATH } from "../../../packages/shared/src/appLinks.ts";
import {
  isValidPersonalConnectHostnameForZone,
  normalizePersonalConnectDeviceSlug,
  type PersonalConnectDeviceEntry,
  type PersonalConnectProvisionedHostConfig,
} from "../../../packages/shared/src/personalConnectProtocol.ts";

const L3CODE_CONNECT_PROVISION_PATH = "/api/hosts/provision";

export interface ProvisionEnv {
  readonly ACCESS_ISSUER: string;
  readonly OWNER_EMAIL: string;
  readonly DEVICE_ZONE: string;
  readonly PORTAL_ORIGIN: string;
  readonly CLOUDFLARE_API_TOKEN?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly CLOUDFLARE_ZONE_ID?: string;
  readonly DB: {
    prepare(query: string): {
      bind(...values: ReadonlyArray<unknown>): {
        run(): Promise<unknown>;
        all<T = unknown>(): Promise<{ readonly results: T[] }>;
      };
      all<T = unknown>(): Promise<{ readonly results: T[] }>;
    };
  };
}

export interface ProvisionHostRequestInput {
  readonly label?: unknown;
  readonly slug?: unknown;
  readonly hostname?: unknown;
  readonly localPort?: unknown;
}

export type ProvisionHostOutcome =
  | { readonly ok: true; readonly config: PersonalConnectProvisionedHostConfig }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly status: number;
    };

interface CloudflareApiEnvelope<T> {
  readonly success: boolean;
  readonly errors?: ReadonlyArray<{ readonly code?: number; readonly message?: string }>;
  readonly result: T;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function generateBase64Secret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

async function cfRequest<T>(
  fetchFn: typeof fetch,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetchFn(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers,
  });
  const payload = (await response.json().catch(() => null)) as CloudflareApiEnvelope<T> | null;
  if (!response.ok || !payload?.success) {
    const firstError = payload?.errors?.[0]?.message;
    throw new Error(firstError || `Cloudflare API HTTP ${response.status}`);
  }
  return payload.result;
}

export async function provisionPersonalConnectHost(input: {
  readonly env: ProvisionEnv;
  readonly portalOrigin: string;
  readonly body: ProvisionHostRequestInput;
  readonly fetchFn?: typeof fetch;
}): Promise<ProvisionHostOutcome> {
  const fetchFn = input.fetchFn ?? fetch;
  const { env } = input;
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim();
  if (!apiToken) {
    return {
      ok: false,
      status: 200,
      code: "cloudflare_token_missing",
      message: "Cloudflare Worker 尚未配置 CLOUDFLARE_API_TOKEN Secret，请先配置或切换为手动接入。",
    };
  }

  const rawLabel = typeof input.body.label === "string" ? input.body.label.trim() : "";
  const rawSlug = typeof input.body.slug === "string" ? input.body.slug.trim() : "";
  const slug = normalizePersonalConnectDeviceSlug(rawSlug || rawLabel || "computer");
  const label = (rawLabel || slug).slice(0, 80);

  const requestedPort =
    typeof input.body.localPort === "number" &&
    Number.isInteger(input.body.localPort) &&
    input.body.localPort >= 1 &&
    input.body.localPort <= 65535
      ? input.body.localPort
      : 3773;

  const zone = env.DEVICE_ZONE.trim().toLowerCase();
  const requestedHostname =
    typeof input.body.hostname === "string" && input.body.hostname.trim()
      ? input.body.hostname.trim().toLowerCase()
      : `${slug}.${zone}`;
  if (!isValidPersonalConnectHostnameForZone(requestedHostname, zone, input.portalOrigin)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_hostname",
      message: `主机域名必须是 *.${zone} 下的有效子域名，且不能与控制台域名冲突。`,
    };
  }

  let zoneId = env.CLOUDFLARE_ZONE_ID?.trim() || "";
  let accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || "";
  if (!zoneId || !accountId) {
    const zones = await cfRequest<
      ReadonlyArray<{ readonly id: string; readonly account?: { readonly id?: string } }>
    >(fetchFn, apiToken, `/zones?name=${encodeURIComponent(zone)}&status=active`);
    const matchedZone = zones[0];
    if (!matchedZone?.id) {
      return {
        ok: false,
        status: 404,
        code: "zone_not_found",
        message: `未在 Cloudflare 中找到已激活的域名 Zone：${zone}`,
      };
    }
    zoneId ||= matchedZone.id;
    accountId ||= matchedZone.account?.id?.trim() ?? "";
  }
  if (!accountId) {
    return {
      ok: false,
      status: 400,
      code: "account_not_found",
      message: "未能解析 Cloudflare Account ID。",
    };
  }

  const hostLabel = requestedHostname.slice(0, -(zone.length + 1));
  const tunnelName = `l3code-${hostLabel}`.slice(0, 63);
  const existingTunnels = await cfRequest<
    ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly config_src?: string;
      readonly connections?: ReadonlyArray<unknown>;
    }>
  >(
    fetchFn,
    apiToken,
    `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel?name=${encodeURIComponent(tunnelName)}&is_deleted=false`,
  );

  let tunnelId = "";
  let tunnelToken: string | null = null;
  let tunnelCredentialsJson: string | null = null;
  const existingTunnel = existingTunnels[0];

  if (existingTunnel && (existingTunnel.connections?.length ?? 0) > 0) {
    tunnelId = existingTunnel.id;
    await cfRequest<unknown>(
      fetchFn,
      apiToken,
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      {
        method: "PUT",
        body: JSON.stringify({
          config: {
            ingress: [
              { hostname: requestedHostname, service: `http://127.0.0.1:${requestedPort}` },
              { service: "http_status:404" },
            ],
          },
        }),
      },
    );
    tunnelToken = await cfRequest<string>(
      fetchFn,
      apiToken,
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`,
    );
  } else {
    if (existingTunnel) {
      await cfRequest<unknown>(
        fetchFn,
        apiToken,
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(existingTunnel.id)}`,
        { method: "DELETE" },
      ).catch(() => undefined);
    }
    const tunnelSecret = generateBase64Secret();
    const createdTunnel = await cfRequest<{ readonly id: string; readonly name: string }>(
      fetchFn,
      apiToken,
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`,
      {
        method: "POST",
        body: JSON.stringify({
          name: tunnelName,
          config_src: "local",
          tunnel_secret: tunnelSecret,
        }),
      },
    );
    tunnelId = createdTunnel.id;
    tunnelCredentialsJson = JSON.stringify({
      AccountTag: accountId,
      TunnelID: tunnelId,
      TunnelName: tunnelName,
      TunnelSecret: tunnelSecret,
    });
  }

  const cnameTarget = `${tunnelId}.cfargotunnel.com`;
  const existingRecords = await cfRequest<
    ReadonlyArray<{ readonly id: string; readonly type: string; readonly content: string }>
  >(
    fetchFn,
    apiToken,
    `/zones/${encodeURIComponent(zoneId)}/dns_records?name=${encodeURIComponent(requestedHostname)}&per_page=10`,
  );
  const existingCname = existingRecords.find((record) => record.type === "CNAME");
  if (!existingCname && existingRecords.length > 0) {
    return {
      ok: false,
      status: 409,
      code: "dns_conflict",
      message: `${requestedHostname} 已存在非 CNAME DNS 记录，请更换子域名前缀。`,
    };
  }
  const dnsBody = JSON.stringify({
    type: "CNAME",
    name: requestedHostname,
    content: cnameTarget,
    proxied: true,
    ttl: 1,
  });
  if (existingCname) {
    await cfRequest<unknown>(
      fetchFn,
      apiToken,
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(existingCname.id)}`,
      { method: "PATCH", body: dnsBody },
    );
  } else {
    await cfRequest<unknown>(
      fetchFn,
      apiToken,
      `/zones/${encodeURIComponent(zoneId)}/dns_records`,
      { method: "POST", body: dnsBody },
    );
  }

  const accessDomain = `${requestedHostname}${L3CODE_CONNECT_PAIR_PATH}`;
  const apps = await cfRequest<
    ReadonlyArray<{ readonly id: string; readonly aud: string; readonly domain?: string }>
  >(fetchFn, apiToken, `/accounts/${encodeURIComponent(accountId)}/access/apps?per_page=100`);
  let app = apps.find((entry) => entry.domain?.toLowerCase() === accessDomain);
  if (!app) {
    app = await cfRequest<{ readonly id: string; readonly aud: string; readonly domain?: string }>(
      fetchFn,
      apiToken,
      `/accounts/${encodeURIComponent(accountId)}/access/apps`,
      {
        method: "POST",
        body: JSON.stringify({
          name: `L3code Connect (${label})`,
          domain: accessDomain,
          type: "self_hosted",
          session_duration: "720h",
          auto_redirect_to_identity: false,
        }),
      },
    );
  }

  const policies = await cfRequest<
    ReadonlyArray<{
      readonly id: string;
      readonly decision?: string;
      readonly include?: ReadonlyArray<{ readonly email?: { readonly email?: string } }>;
    }>
  >(
    fetchFn,
    apiToken,
    `/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(app.id)}/policies`,
  );
  const ownerEmail = env.OWNER_EMAIL.trim().toLowerCase();
  const hasOwnerPolicy = policies.some(
    (policy) =>
      policy.decision === "allow" &&
      policy.include?.some((rule) => rule.email?.email?.toLowerCase() === ownerEmail),
  );
  if (!hasOwnerPolicy) {
    await cfRequest<unknown>(
      fetchFn,
      apiToken,
      `/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(app.id)}/policies`,
      {
        method: "POST",
        body: JSON.stringify({
          name: "Owner",
          decision: "allow",
          precedence: policies.length + 1,
          include: [{ email: { email: ownerEmail } }],
        }),
      },
    );
  }

  await env.DB.prepare("INSERT OR REPLACE INTO devices (hostname, label) VALUES (?, ?)")
    .bind(requestedHostname, label)
    .run();

  return {
    ok: true,
    config: {
      hostname: requestedHostname,
      label,
      publicOrigin: `https://${requestedHostname}`,
      issuer: env.ACCESS_ISSUER.trim(),
      hostAccessAudience: app.aud,
      ownerEmail,
      tunnelId,
      tunnelName,
      tunnelToken,
      tunnelCredentialsJson,
      localPort: requestedPort,
    },
  };
}

export function renderProvisionWizardHtml(input: {
  readonly state: string;
  readonly defaultLabel: string;
  readonly defaultSlug: string;
  readonly defaultPort: number;
  readonly deviceZone: string;
  readonly ownerEmail: string;
  readonly hasToken: boolean;
}): string {
  const bootstrapJson = JSON.stringify({
    state: input.state,
    provisionPath: L3CODE_CONNECT_PROVISION_PATH,
    deviceZone: input.deviceZone,
  }).replaceAll("<", "\\u003c");

  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>接入 L3code Connect</title>
<style>
  :root { color-scheme: dark light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; padding: 24px; background: #0f1115; color: #f4f4f5; }
  .card { max-width: 440px; margin: 0 auto; background: #181a20; border: 1px solid #2a2d36; border-radius: 14px; padding: 20px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { font-size: 13px; color: #a1a1aa; margin: 0 0 16px; line-height: 1.5; }
  label { display: block; font-size: 12px; color: #d4d4d8; margin-bottom: 6px; }
  input { width: 100%; box-sizing: border-box; padding: 9px 11px; border-radius: 8px; border: 1px solid #303440; background: #0f1115; color: #f4f4f5; font-size: 14px; margin-bottom: 14px; }
  .suffix { font-size: 12px; color: #71717a; margin-top: -8px; margin-bottom: 14px; }
  button { width: 100%; padding: 10px 14px; border-radius: 9px; border: 0; background: #f4f4f5; color: #0f1115; font-weight: 600; font-size: 14px; cursor: pointer; }
  button:disabled { opacity: 0.6; cursor: wait; }
  .status { margin-top: 12px; font-size: 13px; line-height: 1.5; }
  .error { color: #f87171; }
  .ok { color: #4ade80; }
</style>
<div class="card">
  <h1>一键接入 L3code Connect</h1>
  <p>已通过账号 <strong>${escapeHtml(input.ownerEmail)}</strong> 验证。点击下方按钮将自动为你创建 Cloudflare 隧道、绑定域名并配置安全防护。</p>
  <form id="provision-form">
    <label for="label">电脑显示名称</label>
    <input id="label" name="label" required maxlength="80" value="${escapeHtml(input.defaultLabel)}" />
    <label for="slug">专属子域名前缀</label>
    <input id="slug" name="slug" required maxlength="48" pattern="[a-z0-9-]+" value="${escapeHtml(input.defaultSlug)}" />
    <div class="suffix">将分配域名：<span id="domain-preview">${escapeHtml(input.defaultSlug)}.${escapeHtml(input.deviceZone)}</span></div>
    <input id="localPort" type="hidden" value="${String(input.defaultPort)}" />
    <button id="submit-btn" type="submit">${input.hasToken ? "立即一键接入这台电脑" : "继续校验并尝试接入"}</button>
  </form>
  <div id="status" class="status"></div>
</div>
<script>
const BOOTSTRAP = ${bootstrapJson};
const slugEl = document.getElementById("slug");
const previewEl = document.getElementById("domain-preview");
const statusEl = document.getElementById("status");
const submitBtn = document.getElementById("submit-btn");
slugEl.addEventListener("input", () => {
  previewEl.textContent = (slugEl.value.trim() || "computer") + "." + BOOTSTRAP.deviceZone;
});
function deliver(payload) {
  const serialized = JSON.stringify(payload);
  window.l3codeDesktopBridge?.postMessage(serialized);
  window.ReactNativeWebView?.postMessage(serialized);
}
document.getElementById("provision-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  submitBtn.disabled = true;
  statusEl.className = "status";
  statusEl.textContent = "正在创建 Cloudflare 隧道与域名，请稍候…";
  try {
    const response = await fetch(BOOTSTRAP.provisionPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        label: document.getElementById("label").value,
        slug: slugEl.value,
        localPort: Number(document.getElementById("localPort").value) || 3773,
      }),
    });
    const data = await response.json();
    if (!data.ok) {
      statusEl.className = "status error";
      statusEl.textContent = data.message || "接入失败";
      deliver({ state: BOOTSTRAP.state, provisionError: data.code || "provision_failed", message: data.message });
      submitBtn.disabled = false;
      return;
    }
    statusEl.className = "status ok";
    statusEl.textContent = "配置已下发至本机，正在启动隧道…";
    deliver({ state: BOOTSTRAP.state, provision: data.config });
  } catch (err) {
    statusEl.className = "status error";
    statusEl.textContent = "请求失败：" + String(err);
    deliver({ state: BOOTSTRAP.state, provisionError: "network_error", message: String(err) });
    submitBtn.disabled = false;
  }
});
</script>
</html>`;
}

export function renderInteractivePortalHtml(input: {
  readonly state: string;
  readonly devices: ReadonlyArray<PersonalConnectDeviceEntry>;
  readonly portalOrigin: string;
  readonly clientKind: string | null;
  readonly returnOrigin: string | null;
}): string {
  const singleHostname = input.devices.length === 1 ? input.devices[0]!.hostname : null;
  const payload = {
    state: input.state,
    hostname: singleHostname,
    devices: input.devices,
  };
  const payloadJson = JSON.stringify(payload).replaceAll("<", "\\u003c");
  const returnOriginJson = JSON.stringify(input.returnOrigin).replaceAll("<", "\\u003c");
  const rowsHtml =
    input.devices.length === 0
      ? `<p class="empty">当前账号下还没有已接入的电脑。请在需要连接的电脑打开 L3code 设置 → 共享与访问 → 一键接入。</p>`
      : input.devices
          .map(
            (device) =>
              `<li><a class="device" href="https://${escapeHtml(device.hostname)}/api/l3code/connect?client=web"><strong>${escapeHtml(device.label)}</strong><span>${escapeHtml(device.hostname)}</span></a></li>`,
          )
          .join("");

  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>正在查找电脑…</title>
<style>
  :root { color-scheme: dark light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; padding: 24px; background: #0f1115; color: #f4f4f5; }
  .card { max-width: 440px; margin: 0 auto; background: #181a20; border: 1px solid #2a2d36; border-radius: 14px; padding: 20px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { font-size: 13px; color: #a1a1aa; margin: 0 0 14px; }
  ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
  a.device { display: flex; flex-direction: column; gap: 3px; padding: 12px 14px; border-radius: 10px; background: #111318; border: 1px solid #2a2d36; text-decoration: none; color: inherit; }
  a.device:hover { border-color: #60a5fa; }
  a.device span { font-size: 12px; color: #a1a1aa; font-family: ui-monospace, monospace; }
  .empty { color: #fbbf24; }
</style>
<div class="card">
  <h1>${input.devices.length > 0 ? "选择要连接的电脑" : "未找到可用电脑"}</h1>
  <p>点击任意电脑将自动完成配对与同步；在客户端 App 中将自动接管以下列表。</p>
  <ul>${rowsHtml}</ul>
</div>
<script type="application/json" id="l3code-connect-result">${payloadJson}</script>
<script>
const RESULT = ${payloadJson};
const RETURN_ORIGIN = ${returnOriginJson};
window.ReactNativeWebView?.postMessage(JSON.stringify(RESULT));
window.l3codeDesktopBridge?.postMessage(JSON.stringify(RESULT));
if (RETURN_ORIGIN && window.opener) {
  window.opener.postMessage(RESULT, RETURN_ORIGIN);
}
</script>
</html>`;
}

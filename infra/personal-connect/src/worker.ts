import {
  createPersonalConnectAccessVerifier,
  escapePersonalConnectHtml,
  PERSONAL_CONNECT_PAIR_PATH,
  personalConnectAppPage,
  personalConnectOrigin,
  personalConnectPage,
  personalConnectPageHeaders,
} from "../../../packages/shared/src/personalConnect.ts";
import {
  isL3codeConnectState,
  L3CODE_CONNECT_MOBILE_PATH,
} from "../../../packages/shared/src/appLinks.ts";

interface Statement {
  bind(...values: string[]): Statement;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

interface Env {
  readonly DB: { prepare(query: string): Statement };
  readonly PORTAL_ORIGIN: string;
  readonly DEVICE_ZONE: string;
  readonly ACCESS_ISSUER?: string;
  readonly ACCESS_AUDIENCE?: string;
  readonly OWNER_EMAIL?: string;
}

interface Device {
  readonly hostname: string;
  readonly label: string;
}

const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function normalizeDeviceHostname(value: FormDataEntryValue | null, zone: string, portal: URL) {
  if (typeof value !== "string") return null;
  const hostname = value.trim().toLowerCase();
  const suffix = `.${zone}`;
  return hostname.endsWith(suffix) &&
    hostname !== portal.hostname &&
    hostLabel.test(hostname.slice(0, -suffix.length))
    ? hostname
    : null;
}

function page(title: string, content = "", status = 200) {
  return new Response(personalConnectPage(title, content), {
    status,
    headers: { ...personalConnectPageHeaders, "content-type": "text/html; charset=utf-8" },
  });
}

const verifiers = new WeakMap<Env, ReturnType<typeof createPersonalConnectAccessVerifier>>();

function accessVerifier(env: Env) {
  if (verifiers.has(env)) return verifiers.get(env);
  const verifier =
    env.ACCESS_ISSUER && env.ACCESS_AUDIENCE && env.OWNER_EMAIL
      ? createPersonalConnectAccessVerifier({
          issuer: env.ACCESS_ISSUER,
          audience: env.ACCESS_AUDIENCE,
          ownerEmail: env.OWNER_EMAIL,
        })
      : null;
  verifiers.set(env, verifier);
  return verifier;
}

async function listDevices(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT hostname, label FROM devices ORDER BY label, hostname",
  ).all<Device>();
  const devices = results
    .map(({ label, hostname }) => {
      const name = escapePersonalConnectHtml(label);
      const host = escapePersonalConnectHtml(hostname);
      return `<li><div><a href="https://${host}${PERSONAL_CONNECT_PAIR_PATH}">${name}</a><br><small>${host}</small></div>
<form method="post"><input type="hidden" name="hostname" value="${host}"><button name="action" value="remove" aria-label="移除 ${name}">移除</button></form></li>`;
    })
    .join("");
  return page(
    "我的电脑",
    `${devices ? `<ul>${devices}</ul>` : "<p>添加第一个已经配置隧道的环境。</p>"}
<h2>登记环境</h2>
<form method="post">
<label>电脑名称<input name="label" maxlength="80" required></label>
<label>隧道子域名<input name="hostname" maxlength="253" placeholder="home.${escapePersonalConnectHtml(env.DEVICE_ZONE)}" required></label>
<button name="action" value="add">登记</button>
</form>
<p><a href="/cdn-cgi/access/logout">退出登录</a></p>`,
  );
}

function safeReturnOrigin(raw: string | null, deviceZone: string): string | null {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const zone = deviceZone.trim().toLowerCase();
  if (
    parsed.protocol === "http:" &&
    (host === "localhost" || host === "127.0.0.1" || host === "[::1]")
  ) {
    return parsed.origin;
  }
  if (
    parsed.protocol === "https:" &&
    (host === "app.t3.codes" || (zone.length > 0 && host.endsWith(`.${zone}`)))
  ) {
    return parsed.origin;
  }
  return null;
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function listValidDevices(env: Env, portal: URL): Promise<ReadonlyArray<Device>> {
  const { results } = await env.DB.prepare(
    "SELECT hostname, label FROM devices ORDER BY hostname LIMIT 100",
  ).all<Device>();
  const devices: Device[] = [];
  for (const row of results) {
    const normalized = normalizeDeviceHostname(row?.hostname ?? null, env.DEVICE_ZONE, portal);
    if (!normalized) continue;
    devices.push({
      hostname: normalized,
      label: row.label?.trim() || normalized,
    });
  }
  return devices;
}

async function discoverMobileHost(url: URL, env: Env, portal: URL) {
  const state = url.searchParams.get("state");
  if (!isL3codeConnectState(state)) return page("连接请求无效", "", 400);
  const devices = await listValidDevices(env, portal);
  const hostname = devices.length === 1 ? (devices[0]?.hostname ?? null) : null;
  const clientKind = url.searchParams.get("client");
  const returnOrigin = safeReturnOrigin(url.searchParams.get("returnOrigin"), env.DEVICE_ZONE);

  if (clientKind === "web" || returnOrigin !== null) {
    const { renderInteractivePortalHtml } = await import("./provisioning.ts");
    return htmlResponse(
      renderInteractivePortalHtml({
        state,
        devices,
        portalOrigin: portal.origin,
        clientKind,
        returnOrigin,
      }),
    );
  }

  const legacyResult = JSON.stringify({ state, hostname }).replaceAll("<", "\\u003c");
  const fullDevices = JSON.stringify(devices).replaceAll("<", "\\u003c");
  return personalConnectAppPage(
    "正在查找电脑…",
    `const base = ${legacyResult};
const devices = ${fullDevices};
const msg = JSON.stringify({ ...base, devices });
window.ReactNativeWebView?.postMessage(msg);
window.l3codeDesktopBridge?.postMessage(msg);`,
  );
}

async function updateDevices(request: Request, env: Env, portal: URL) {
  if (request.headers.get("origin") !== portal.origin) return page("请求被拒绝", "", 403);
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/x-www-form-urlencoded") {
    return page("请求格式不受支持", "", 415);
  }
  const reader = request.body?.getReader();
  if (!reader) return page("请求正文为空", "", 400);
  const decoder = new TextDecoder();
  let body = "";
  let bytes = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.byteLength;
    if (bytes > 2048) {
      await reader.cancel();
      return page("请求过长", "", 413);
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  const form = new URLSearchParams(body + decoder.decode());
  const hostname = normalizeDeviceHostname(form.get("hostname"), env.DEVICE_ZONE, portal);
  if (!hostname) return page("请输入有效的隧道子域名", '<p><a href="/">返回</a></p>', 400);
  const action = form.get("action");
  if (action === "remove") {
    await env.DB.prepare("DELETE FROM devices WHERE hostname = ?").bind(hostname).run();
  } else if (action === "add") {
    const name = form.get("label")?.trim() ?? "";
    if (!name || name.length > 80) {
      return page("请输入有效的电脑名称", '<p><a href="/">返回</a></p>', 400);
    }
    await env.DB.prepare(
      "INSERT INTO devices (hostname, label) VALUES (?, ?) ON CONFLICT (hostname) DO UPDATE SET label = excluded.label",
    )
      .bind(hostname, name)
      .run();
  } else {
    return page("未知操作", "", 400);
  }
  return new Response(null, {
    status: 303,
    headers: { ...personalConnectPageHeaders, location: "/" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const portal = personalConnectOrigin(env.PORTAL_ORIGIN);
    const url = new URL(request.url);
    const supportedPaths = [
      "/",
      L3CODE_CONNECT_MOBILE_PATH,
      "/provision",
      "/api/hosts",
      "/api/hosts/provision",
    ];
    if (!portal || url.origin !== portal.origin || !supportedPaths.includes(url.pathname))
      return page("页面不存在", "", 404);
    const verify = accessVerifier(env);
    if (!verify) return page("登录尚未配置", "", 503);
    if (!(await verify(request.headers.get("cf-access-jwt-assertion")))) {
      return page("登录验证失败", "", 403);
    }

    try {
      if (url.pathname === L3CODE_CONNECT_MOBILE_PATH) {
        if (request.method !== "GET") return page("请求方法不受支持", "", 405);
        return await discoverMobileHost(url, env, portal);
      }
      if (url.pathname === "/provision") {
        if (request.method !== "GET") return page("请求方法不受支持", "", 405);
        const state = url.searchParams.get("state");
        if (!isL3codeConnectState(state)) return page("接入请求无效", "", 400);
        const { renderProvisionWizardHtml } = await import("./provisioning.ts");
        const { normalizePersonalConnectDeviceSlug } =
          await import("../../../packages/shared/src/personalConnectProtocol.ts");
        const defaultLabel = (url.searchParams.get("label")?.trim() || "我的电脑").slice(0, 80);
        const defaultSlug = normalizePersonalConnectDeviceSlug(
          url.searchParams.get("slug")?.trim() || defaultLabel,
        );
        const rawPort = Number(url.searchParams.get("port"));
        const defaultPort =
          Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 3773;
        const extendedEnv = env as Env & { readonly CLOUDFLARE_API_TOKEN?: string };
        return htmlResponse(
          renderProvisionWizardHtml({
            state,
            defaultLabel,
            defaultSlug,
            defaultPort,
            deviceZone: env.DEVICE_ZONE,
            ownerEmail: env.OWNER_EMAIL,
            hasToken: Boolean(extendedEnv.CLOUDFLARE_API_TOKEN?.trim()),
          }),
        );
      }
      if (url.pathname === "/api/hosts") {
        if (request.method === "GET") {
          const devices = await listValidDevices(env, portal);
          return jsonResponse({ ok: true, zone: env.DEVICE_ZONE, devices });
        }
        if (request.method === "DELETE") {
          const body = (await request.json().catch(() => ({}))) as { readonly hostname?: unknown };
          const rawHostname =
            typeof body.hostname === "string" ? body.hostname : url.searchParams.get("hostname");
          const normalized = normalizeDeviceHostname(rawHostname ?? null, env.DEVICE_ZONE, portal);
          if (!normalized) {
            return jsonResponse({ ok: false, message: "主机域名无效" }, 400);
          }
          await env.DB.prepare("DELETE FROM devices WHERE hostname = ?").bind(normalized).run();
          return jsonResponse({ ok: true, hostname: normalized });
        }
        return jsonResponse({ ok: false, message: "请求方法不受支持" }, 405);
      }
      if (url.pathname === "/api/hosts/provision") {
        if (request.method !== "POST") {
          return jsonResponse({ ok: false, message: "请求方法不受支持" }, 405);
        }
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const { provisionPersonalConnectHost } = await import("./provisioning.ts");
        const extendedEnv = env as Env & {
          readonly CLOUDFLARE_API_TOKEN?: string;
          readonly CLOUDFLARE_ACCOUNT_ID?: string;
          readonly CLOUDFLARE_ZONE_ID?: string;
        };
        const result = await provisionPersonalConnectHost({
          env: extendedEnv,
          portalOrigin: portal.origin,
          body,
        });
        return jsonResponse(
          result.ok
            ? { ok: true, config: result.config }
            : { ok: false, code: result.code, message: result.message },
          result.ok ? 200 : result.status,
        );
      }
      if (request.method === "GET") return await listDevices(env);
      if (request.method === "POST") return await updateDevices(request, env, portal);
      return page("请求方法不受支持", "", 405);
    } catch {
      return page("环境列表暂不可用", "", 503);
    }
  },
};

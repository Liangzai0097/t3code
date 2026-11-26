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

async function discoverMobileHost(url: URL, env: Env, portal: URL) {
  const state = url.searchParams.get("state");
  if (!isL3codeConnectState(state)) return page("连接请求无效", "", 400);
  const { results } = await env.DB.prepare(
    "SELECT hostname, label FROM devices ORDER BY hostname LIMIT 2",
  ).all<Device>();
  const hostname =
    results.length === 1
      ? normalizeDeviceHostname(results[0]?.hostname ?? null, env.DEVICE_ZONE, portal)
      : null;
  const result = JSON.stringify({ state, hostname }).replaceAll("<", "\\u003c");
  return personalConnectAppPage(
    "正在查找电脑…",
    `window.ReactNativeWebView?.postMessage(JSON.stringify(${result}));`,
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
    if (
      !portal ||
      url.origin !== portal.origin ||
      !["/", L3CODE_CONNECT_MOBILE_PATH].includes(url.pathname)
    )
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
      if (request.method === "GET") return await listDevices(env);
      if (request.method === "POST") return await updateDevices(request, env, portal);
      return page("请求方法不受支持", "", 405);
    } catch {
      return page("环境列表暂不可用", "", 503);
    }
  },
};

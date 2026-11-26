import { createRemoteJWKSet, jwtVerify } from "jose";

export { L3CODE_CONNECT_PAIR_PATH as PERSONAL_CONNECT_PAIR_PATH } from "./appLinks.ts";

export function personalConnectOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  const url = URL.parse(value);
  return url?.protocol === "https:" && value === url.origin ? url : null;
}

export function createPersonalConnectAccessVerifier(input: {
  readonly issuer: string;
  readonly audience: string;
  readonly ownerEmail: string;
}) {
  const issuer = personalConnectOrigin(input.issuer);
  const owner = input.ownerEmail.trim().toLowerCase();
  if (!issuer?.hostname.endsWith(".cloudflareaccess.com") || !input.audience.trim() || !owner) {
    return null;
  }
  const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));

  return async (token: string | null | undefined): Promise<boolean> => {
    if (!token || token.length > 8192) return false;
    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ["RS256"],
        issuer: issuer.origin,
        audience: input.audience,
        requiredClaims: ["sub", "exp", "iat", "email", "type"],
      });
      return (
        payload.type === "app" &&
        typeof payload.sub === "string" &&
        payload.sub.length > 0 &&
        typeof payload.email === "string" &&
        payload.email.toLowerCase() === owner
      );
    } catch {
      return false;
    }
  };
}

export function escapePersonalConnectHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export const personalConnectPageHeaders = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

export function personalConnectAppPage(title: string, script: string): Response {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  return new Response(personalConnectPage(title, `<script nonce="${nonce}">${script}</script>`), {
    headers: {
      ...personalConnectPageHeaders,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `${personalConnectPageHeaders["content-security-policy"]}; script-src 'nonce-${nonce}'; connect-src 'self'`,
    },
  });
}

export function personalConnectPage(title: string, content: string): string {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapePersonalConnectHtml(title)} · L3code</title><style>
:root{color-scheme:light dark;font:16px/1.6 system-ui,sans-serif}body{max-width:40rem;margin:3rem auto;padding:0 1rem}a{color:LinkText}button,input{font:inherit;padding:.35em .6em}input{box-sizing:border-box;width:100%;margin:.4rem 0 .8rem}ul{padding:0;list-style:none}li{display:flex;justify-content:space-between;align-items:baseline;gap:1em;margin-bottom:.6rem}small{overflow-wrap:anywhere}</style><main><h1>${escapePersonalConnectHtml(title)}</h1>${content}</main></html>`;
}

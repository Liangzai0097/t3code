export const L3CODE_CONNECT_NAME = "L3code Connect";
export const L3CODE_CONNECT_URL = "https://relay.l1angzai.xyz";
export const L3CODE_CONNECT_ACCESS_URL = "https://shrill-unit-05da.cloudflareaccess.com";
export const L3CODE_CONNECT_MOBILE_PATH = "/mobile";
export const L3CODE_CONNECT_PROVISION_PAGE_PATH = "/provision";
export const L3CODE_CONNECT_PAIR_PATH = "/api/l3code/connect";
export const L3CODE_CONNECT_STATE_HEADER = "x-l3code-connect-state";

export function isL3codeConnectState(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}

/** Schemes the browser engine loads itself; every other scheme names an app the OS opens. */
const BROWSER_PROTOCOLS = [
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "devtools:",
  "file:",
  "filesystem:",
  "http:",
  "https:",
  "javascript:",
  "view-source:",
];

const browserProtocols: ReadonlySet<string> = new Set(BROWSER_PROTOCOLS);

/** The normalized URL when it is an app link, such as `obsidian:` or `mailto:`, otherwise null. */
export function appLinkUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  return url === null || browserProtocols.has(url.protocol) ? null : url.href;
}

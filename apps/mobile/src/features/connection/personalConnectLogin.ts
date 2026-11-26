import {
  L3CODE_CONNECT_ACCESS_URL,
  L3CODE_CONNECT_MOBILE_PATH,
  L3CODE_CONNECT_PAIR_PATH,
  L3CODE_CONNECT_URL,
} from "@t3tools/shared/appLinks";

const portal = new URL(L3CODE_CONNECT_URL);
const deviceZone = portal.hostname.slice(portal.hostname.indexOf("."));

export function personalConnectLoginUrl(state: string, hostname?: string): string {
  const endpoint = hostname
    ? `https://${hostname}${L3CODE_CONNECT_PAIR_PATH}`
    : `${L3CODE_CONNECT_URL}${L3CODE_CONNECT_MOBILE_PATH}`;
  return `${endpoint}?state=${encodeURIComponent(state)}`;
}

export function personalConnectNavigationAllowed(value: string, start: string): boolean {
  if (value === start) return true;
  const path = value.split(/[?#]/, 1)[0] ?? "";
  const prefix = [L3CODE_CONNECT_ACCESS_URL, new URL(start).origin].find((origin) =>
    path.startsWith(`${origin}/cdn-cgi/access/`),
  );
  return (
    prefix !== undefined &&
    /^[a-zA-Z0-9_./-]+$/.test(path.slice(prefix.length)) &&
    !path.split("/").some((segment) => segment === "." || segment === "..")
  );
}

type PersonalConnectMessage =
  | { readonly type: "host"; readonly hostname: string }
  | { readonly type: "no-single-host" }
  | { readonly type: "pair"; readonly pairingUrl: string }
  | { readonly type: "error" };

export function readPersonalConnectMessage(input: {
  readonly url: string;
  readonly data: string;
  readonly state: string;
  readonly hostname: string | undefined;
}): PersonalConnectMessage | null {
  const start = personalConnectLoginUrl(input.state, input.hostname);
  const origin = new URL(start).origin;
  if (
    (input.url !== start && input.url !== origin && input.url !== `${origin}/`) ||
    input.data.length > 4096
  )
    return null;
  let payload: unknown;
  try {
    payload = JSON.parse(input.data);
  } catch {
    return null;
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("state" in payload) ||
    payload.state !== input.state
  )
    return null;

  if (input.hostname === undefined) {
    if (!("hostname" in payload)) return null;
    if (payload.hostname === null) return { type: "no-single-host" };
    const hostname = payload.hostname;
    if (
      typeof hostname !== "string" ||
      hostname === portal.hostname ||
      !hostname.endsWith(deviceZone) ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname.slice(0, -deviceZone.length))
    )
      return null;
    return { type: "host", hostname };
  }

  if ("error" in payload && payload.error === true) return { type: "error" };
  if (!("pairingUrl" in payload) || typeof payload.pairingUrl !== "string") return null;
  const prefix = `https://${input.hostname}/pair#token=`;
  if (
    !payload.pairingUrl.startsWith(prefix) ||
    !/^[a-zA-Z0-9_-]+$/.test(payload.pairingUrl.slice(prefix.length))
  )
    return null;
  return { type: "pair", pairingUrl: payload.pairingUrl };
}

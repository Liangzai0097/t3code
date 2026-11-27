import {
  L3CODE_CONNECT_ACCESS_URL,
  L3CODE_CONNECT_MOBILE_PATH,
  L3CODE_CONNECT_PAIR_PATH,
  L3CODE_CONNECT_URL,
} from "@t3tools/shared/appLinks";
import {
  isValidPersonalConnectHostnameForZone,
  parsePersonalConnectDeviceList,
  type PersonalConnectDeviceEntry,
} from "@t3tools/shared/personalConnectProtocol";

const portal = new URL(L3CODE_CONNECT_URL);
const deviceZone = portal.hostname.slice(portal.hostname.indexOf(".") + 1);

function isValidDeviceHostname(hostname: string): boolean {
  return isValidPersonalConnectHostnameForZone(hostname, deviceZone, L3CODE_CONNECT_URL);
}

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

export type PersonalConnectMessage =
  | { readonly type: "host"; readonly hostname: string }
  | {
      readonly type: "hosts";
      readonly devices: ReadonlyArray<PersonalConnectDeviceEntry>;
    }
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
    input.data.length > 32_768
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
    if (!("hostname" in payload) && !("devices" in payload)) return null;
    const rawHostname =
      "hostname" in payload && typeof payload.hostname === "string" ? payload.hostname : null;
    const rawDevices = "devices" in payload ? payload.devices : undefined;
    const devices = parsePersonalConnectDeviceList(rawDevices, rawHostname).filter((device) =>
      isValidDeviceHostname(device.hostname),
    );
    if (devices.length === 0) {
      if (rawHostname !== null && !isValidDeviceHostname(rawHostname)) return null;
      return { type: "no-single-host" };
    }
    if (devices.length === 1) {
      return {
        type: "host",
        hostname: devices[0]!.hostname,
      };
    }
    return { type: "hosts", devices };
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

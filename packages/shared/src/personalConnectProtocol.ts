export interface PersonalConnectDeviceEntry {
  readonly hostname: string;
  readonly label: string;
}

export interface PersonalConnectProvisionedHostConfig {
  readonly hostname: string;
  readonly label: string;
  readonly publicOrigin: string;
  readonly issuer: string;
  readonly hostAccessAudience: string;
  readonly ownerEmail: string;
  readonly tunnelId: string;
  readonly tunnelName: string;
  readonly tunnelToken: string | null;
  readonly tunnelCredentialsJson: string | null;
  readonly localPort: number;
}

export interface PersonalConnectPortalBridgePayload {
  readonly state: string;
  readonly hostname: string | null;
  readonly devices?: ReadonlyArray<PersonalConnectDeviceEntry>;
}

export interface PersonalConnectPairBridgePayload {
  readonly state: string;
  readonly pairingUrl?: string;
  readonly error?: boolean;
}

export interface PersonalConnectProvisionBridgePayload {
  readonly state: string;
  readonly provision?: PersonalConnectProvisionedHostConfig;
  readonly provisionError?: string;
  readonly message?: string;
}

export function normalizePersonalConnectDeviceSlug(input: string): string {
  const ascii = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return ascii.length > 0 ? ascii : "device";
}

export function isValidPersonalConnectHostnameForZone(
  hostname: string,
  deviceZone: string,
  portalOrigin: string,
): boolean {
  const normalized = hostname.trim().toLowerCase();
  const zone = deviceZone.trim().toLowerCase();
  if (!normalized || !zone) return false;
  let portalHostname: string;
  try {
    portalHostname = new URL(portalOrigin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (normalized === portalHostname) return false;
  if (!normalized.endsWith(`.${zone}`)) return false;
  const label = normalized.slice(0, -(zone.length + 1));
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
}

export function parsePersonalConnectDeviceList(
  rawDevices: unknown,
  fallbackHostname: string | null,
): ReadonlyArray<PersonalConnectDeviceEntry> {
  const seen = new Set<string>();
  const devices: PersonalConnectDeviceEntry[] = [];
  if (Array.isArray(rawDevices)) {
    for (const item of rawDevices) {
      if (!item || typeof item !== "object") continue;
      const hostname =
        "hostname" in item && typeof item.hostname === "string"
          ? item.hostname.trim().toLowerCase()
          : "";
      const label = "label" in item && typeof item.label === "string" ? item.label.trim() : "";
      if (!hostname || seen.has(hostname)) continue;
      seen.add(hostname);
      devices.push({
        hostname,
        label: label || hostname,
      });
    }
  }
  if (devices.length === 0 && typeof fallbackHostname === "string" && fallbackHostname.trim()) {
    const normalized = fallbackHostname.trim().toLowerCase();
    devices.push({ hostname: normalized, label: normalized });
  }
  return devices;
}

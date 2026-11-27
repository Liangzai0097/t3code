import { describe, expect, it, vi } from "vite-plus/test";
import { provisionPersonalConnectHost } from "./provisioning.ts";

function makeMockDb() {
  const rows = new Map<string, string>();
  return {
    rows,
    db: {
      prepare(query: string) {
        return {
          bind(...values: ReadonlyArray<unknown>) {
            return {
              async run() {
                if (query.startsWith("INSERT OR REPLACE INTO devices")) {
                  rows.set(String(values[0]), String(values[1]));
                }
                return {};
              },
              async all<T = unknown>() {
                return { results: [] as T[] };
              },
            };
          },
          async all<T = unknown>() {
            return {
              results: [...rows.entries()].map(([hostname, label]) => ({
                hostname,
                label,
              })) as T[],
            };
          },
        };
      },
    },
  };
}

describe("provisionPersonalConnectHost", () => {
  const baseEnv = () => {
    const mock = makeMockDb();
    return {
      mock,
      env: {
        ACCESS_ISSUER: "https://team.cloudflareaccess.com",
        OWNER_EMAIL: "owner@example.com",
        DEVICE_ZONE: "example.xyz",
        PORTAL_ORIGIN: "https://relay.example.xyz",
        CLOUDFLARE_API_TOKEN: "cf-secret-token",
        DB: mock.db,
      },
    };
  };

  it("returns cloudflare_token_missing when CLOUDFLARE_API_TOKEN is absent", async () => {
    const { env } = baseEnv();
    const result = await provisionPersonalConnectHost({
      env: { ...env, CLOUDFLARE_API_TOKEN: undefined },
      portalOrigin: "https://relay.example.xyz",
      body: { label: "MacBook Pro", localPort: 3773 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("cloudflare_token_missing");
    }
  });

  it("provisions tunnel, DNS CNAME, Access app and D1 entry cleanly for a new host", async () => {
    const { env, mock } = baseEnv();
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, body: parsedBody });

      if (url.includes("/zones?name=example.xyz")) {
        return Response.json({
          success: true,
          result: [{ id: "zone-1", account: { id: "acct-1" } }],
        });
      }
      if (url.includes("/cfd_tunnel?name=l3code-home-mac")) {
        return Response.json({ success: true, result: [] });
      }
      if (url.endsWith("/accounts/acct-1/cfd_tunnel") && method === "POST") {
        return Response.json({
          success: true,
          result: { id: "tun-123", name: "l3code-home-mac" },
        });
      }
      if (url.includes("/zones/zone-1/dns_records?name=home-mac.example.xyz")) {
        return Response.json({ success: true, result: [] });
      }
      if (url.endsWith("/zones/zone-1/dns_records") && method === "POST") {
        return Response.json({ success: true, result: { id: "dns-1" } });
      }
      if (url.endsWith("/accounts/acct-1/access/apps?per_page=100")) {
        return Response.json({ success: true, result: [] });
      }
      if (url.endsWith("/accounts/acct-1/access/apps") && method === "POST") {
        return Response.json({
          success: true,
          result: {
            id: "app-1",
            aud: "aud-host-123",
            domain: "home-mac.example.xyz/api/l3code/connect",
          },
        });
      }
      if (url.endsWith("/accounts/acct-1/access/apps/app-1/policies") && method === "GET") {
        return Response.json({ success: true, result: [] });
      }
      if (url.endsWith("/accounts/acct-1/access/apps/app-1/policies") && method === "POST") {
        return Response.json({ success: true, result: { id: "pol-1" } });
      }
      throw new Error(`Unexpected Cloudflare fetch: ${method} ${url}`);
    });

    const outcome = await provisionPersonalConnectHost({
      env,
      portalOrigin: "https://relay.example.xyz",
      body: { label: "Home Mac", localPort: 45123 },
      fetchFn,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.config.hostname).toBe("home-mac.example.xyz");
    expect(outcome.config.label).toBe("Home Mac");
    expect(outcome.config.publicOrigin).toBe("https://home-mac.example.xyz");
    expect(outcome.config.hostAccessAudience).toBe("aud-host-123");
    expect(outcome.config.tunnelId).toBe("tun-123");
    expect(outcome.config.tunnelName).toBe("l3code-home-mac");
    expect(outcome.config.localPort).toBe(45123);
    expect(outcome.config.tunnelCredentialsJson).toBeTruthy();
    const creds = JSON.parse(outcome.config.tunnelCredentialsJson!);
    expect(creds.AccountTag).toBe("acct-1");
    expect(creds.TunnelID).toBe("tun-123");
    expect(typeof creds.TunnelSecret).toBe("string");
    expect(mock.rows.get("home-mac.example.xyz")).toBe("Home Mac");

    const accessAppPost = requests.find(
      (req) => req.url.endsWith("/access/apps") && req.method === "POST",
    );
    expect(accessAppPost?.body).toMatchObject({
      domain: "home-mac.example.xyz/api/l3code/connect",
      type: "self_hosted",
    });
  });

  it("rejects provisioning a hostname equal to the portal origin", async () => {
    const { env } = baseEnv();
    const outcome = await provisionPersonalConnectHost({
      env,
      portalOrigin: "https://relay.example.xyz",
      body: { slug: "relay", label: "Relay", localPort: 3773 },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("invalid_hostname");
    }
  });
});

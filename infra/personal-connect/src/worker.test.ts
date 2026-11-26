import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";

import worker from "./worker.ts";

vi.mock(import("../../../packages/shared/src/personalConnect.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  createPersonalConnectAccessVerifier: () => async (token: string | null) => token === "owner",
}));

it("stores only owner-registered hosts, escapes their labels, and supports removal", async () => {
  using database = new NodeSqlite.DatabaseSync(":memory:");
  database.exec(
    NodeFS.readFileSync(new URL("../migrations/0001_devices.sql", import.meta.url), "utf8"),
  );
  const origin = "https://relay.example.test";
  const env = {
    PORTAL_ORIGIN: origin,
    DEVICE_ZONE: "example.test",
    ACCESS_ISSUER: "https://team.cloudflareaccess.com",
    ACCESS_AUDIENCE: "portal-app",
    OWNER_EMAIL: "owner@example.test",
    DB: {
      prepare(query: string) {
        const statement = database.prepare(query);
        let values: string[] = [];
        return {
          bind(...parameters: string[]) {
            values = parameters;
            return this;
          },
          async all<T>() {
            return { results: statement.all(...values) as T[] };
          },
          async run() {
            return statement.run(...values);
          },
        };
      },
    },
  };
  const host = "home.example.test";
  const selectDevices = () => database.prepare("SELECT * FROM devices").all();
  const list = () =>
    worker.fetch(new Request(origin, { headers: { "cf-access-jwt-assertion": "owner" } }), env);
  const state = "cdfceea9-8ac2-4ab1-aa61-158814b9f048";
  const discover = (token = "owner", nonce = state) =>
    worker.fetch(
      new Request(`${origin}/mobile?state=${nonce}`, {
        headers: { "cf-access-jwt-assertion": token },
      }),
      env,
    );
  const post = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(origin, {
        method: "POST",
        body: new URLSearchParams({
          action: "add",
          hostname: host,
          label: "My computer",
          ...fields,
        }),
        headers: { origin, "cf-access-jwt-assertion": "owner", ...headers },
      }),
      env,
    );

  expect((await post({}, { "cf-access-jwt-assertion": "invalid" })).status).toBe(403);
  expect((await post({}, { origin: "https://other.example.test" })).status).toBe(403);
  expect((await post({ hostname: "other.example.com" })).status).toBe(400);
  expect((await post({ hostname: "relay.example.test" })).status).toBe(400);
  expect((await post({ label: "x".repeat(2048) })).status).toBe(413);
  expect(selectDevices()).toHaveLength(0);
  expect((await discover("invalid")).status).toBe(403);
  expect((await discover("owner", "invalid")).status).toBe(400);
  expect(await (await discover()).text()).toContain(`{"state":"${state}","hostname":null}`);

  expect((await post({})).status).toBe(303);
  expect((await post({ hostname: "HOME.example.test", label: "<Mac>" })).status).toBe(303);
  expect(selectDevices()).toEqual([{ hostname: host, label: "<Mac>" }]);
  const html = await (await list()).text();
  expect(html).toContain(`href="https://${host}/api/l3code/connect">&lt;Mac&gt;`);
  expect(html).not.toContain("<Mac>");
  const discovery = await discover();
  expect(discovery.headers.get("cache-control")).toBe("no-store");
  expect(await discovery.text()).toContain(`{"state":"${state}","hostname":"${host}"}`);
  expect((await post({ hostname: "second.example.test" })).status).toBe(303);
  expect(await (await discover()).text()).toContain(`{"state":"${state}","hostname":null}`);
  expect((await post({ action: "remove", hostname: "second.example.test" })).status).toBe(303);

  expect((await post({ action: "remove" })).status).toBe(303);
  expect(selectDevices()).toHaveLength(0);
});

import { describe, expect, it } from "vite-plus/test";
import { L3CODE_CONNECT_ACCESS_URL } from "@t3tools/shared/appLinks";
import {
  personalConnectLoginUrl,
  personalConnectNavigationAllowed,
  readPersonalConnectMessage,
} from "./personalConnectLogin";

const state = "cdfceea9-8ac2-4ab1-aa61-158814b9f048";
const hostname = "home.l1angzai.xyz";

describe("personal Connect login", () => {
  it("limits navigation to the login page and Cloudflare Access routes", () => {
    const start = personalConnectLoginUrl(state);
    expect(personalConnectNavigationAllowed(start, start)).toBe(true);
    expect(
      personalConnectNavigationAllowed(`${L3CODE_CONNECT_ACCESS_URL}/cdn-cgi/access/login`, start),
    ).toBe(true);
    expect(personalConnectNavigationAllowed(`${L3CODE_CONNECT_ACCESS_URL}/other`, start)).toBe(
      false,
    );
    expect(
      personalConnectNavigationAllowed(
        "https://other.cloudflareaccess.com/cdn-cgi/access/login",
        start,
      ),
    ).toBe(false);
    expect(personalConnectNavigationAllowed("t3code://pair", start)).toBe(false);
  });

  it("accepts only trusted discovery messages for this login and an allowed host", () => {
    const read = (value: unknown, url = personalConnectLoginUrl(state)) =>
      readPersonalConnectMessage({ url, data: JSON.stringify(value), state, hostname: undefined });
    expect(read({ state, hostname })).toEqual({ type: "host", hostname });
    expect(read({ state, hostname }, "https://relay.l1angzai.xyz")).toEqual({
      type: "host",
      hostname,
    });
    expect(read({ state, hostname: null })).toEqual({ type: "no-single-host" });
    expect(read({ state, hostname }, "https://elsewhere.test/")).toBeNull();
    expect(read({ state: "previous-attempt", hostname })).toBeNull();
    expect(read({ state, hostname: "home.l1angzai.xyz.other.test" })).toBeNull();
  });

  it("only forwards HTTPS pairing credentials for the discovered host", () => {
    const read = (pairingUrl: string) =>
      readPersonalConnectMessage({
        url: personalConnectLoginUrl(state, hostname),
        data: JSON.stringify({ state, pairingUrl }),
        state,
        hostname,
      });
    const pairingUrl = `https://${hostname}/pair#token=credential`;
    expect(read(pairingUrl)).toEqual({ type: "pair", pairingUrl });
    expect(read(`http://${hostname}/pair#token=credential`)).toBeNull();
    expect(read("https://other.l1angzai.xyz/pair#token=credential")).toBeNull();
    expect(read(`https://${hostname}/pair?token=credential`)).toBeNull();
  });
});

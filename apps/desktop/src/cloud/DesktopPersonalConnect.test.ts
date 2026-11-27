import { describe, expect, it } from "vite-plus/test";
import { isAllowedPersonalConnectAuthUrl } from "./DesktopPersonalConnect.ts";

describe("isAllowedPersonalConnectAuthUrl", () => {
  it("allows L3code Connect portal, Access issuer, and registered device hostnames over HTTPS", () => {
    expect(isAllowedPersonalConnectAuthUrl("https://relay.l1angzai.xyz/mobile?state=123")).toBe(
      true,
    );
    expect(
      isAllowedPersonalConnectAuthUrl(
        "https://shrill-unit-05da.cloudflareaccess.com/cdn-cgi/access/login",
      ),
    ).toBe(true);
    expect(
      isAllowedPersonalConnectAuthUrl("https://macbook-pro.l1angzai.xyz/api/l3code/connect"),
    ).toBe(true);
  });

  it("rejects untrusted hosts and non-HTTPS schemes", () => {
    expect(isAllowedPersonalConnectAuthUrl("http://relay.l1angzai.xyz/mobile")).toBe(false);
    expect(isAllowedPersonalConnectAuthUrl("https://evil.example.com/phish")).toBe(false);
    expect(isAllowedPersonalConnectAuthUrl("javascript:alert(1)")).toBe(false);
  });
});

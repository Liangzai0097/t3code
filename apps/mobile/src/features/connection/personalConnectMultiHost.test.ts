import { L3CODE_CONNECT_MOBILE_PATH, L3CODE_CONNECT_URL } from "@t3tools/shared/appLinks";
import { describe, expect, it } from "vite-plus/test";
import { readPersonalConnectMessage } from "./personalConnectLogin";

const state = "cdfceea9-8ac2-4ab1-aa61-158814b9f048";
const portalUrl = `${L3CODE_CONNECT_URL}${L3CODE_CONNECT_MOBILE_PATH}?state=${state}`;

describe("readPersonalConnectMessage multi-host", () => {
  it("returns multiple hosts when portal provides a devices list", () => {
    const result = readPersonalConnectMessage({
      url: portalUrl,
      state,
      hostname: undefined,
      data: JSON.stringify({
        state,
        hostname: null,
        devices: [
          { hostname: "home-mac.l1angzai.xyz", label: "Home Mac" },
          { hostname: "office-mac.l1angzai.xyz", label: "Office Mac" },
        ],
      }),
    });

    expect(result).toEqual({
      type: "hosts",
      devices: [
        { hostname: "home-mac.l1angzai.xyz", label: "Home Mac" },
        { hostname: "office-mac.l1angzai.xyz", label: "Office Mac" },
      ],
    });
  });

  it("drops invalid hostnames outside the personal device zone", () => {
    const result = readPersonalConnectMessage({
      url: portalUrl,
      state,
      hostname: undefined,
      data: JSON.stringify({
        state,
        hostname: null,
        devices: [
          { hostname: "evil.example.com", label: "Evil" },
          { hostname: "relay.l1angzai.xyz", label: "Portal" },
          { hostname: "studio.l1angzai.xyz", label: "Studio" },
        ],
      }),
    });

    expect(result).toEqual({
      type: "host",
      hostname: "studio.l1angzai.xyz",
    });
  });
});

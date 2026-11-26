import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import { L3CODE_CONNECT_STATE_HEADER } from "@t3tools/shared/appLinks";
import { PERSONAL_CONNECT_PAIR_PATH } from "@t3tools/shared/personalConnect";
import { getPairingTokenFromUrl } from "@t3tools/shared/remote";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PersonalConnectHttp from "./personalConnectHttp.ts";

const issuer = "https://l3code-test.cloudflareaccess.com";
const origin = "https://home.example.test";
const audience = "host-application";
const owner = "owner@example.test";

const layerPolicy = ManagedPolicy.layerTest();
const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "l3code-connect-test-" })),
  Layer.provide([layerPolicy, NodeServices.layer, NodeCrypto.layer]),
);

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const signatureAlgorithm = "RSASSA-PKCS1-v1_5";
const makeSigningKey = () =>
  crypto.subtle.generateKey(
    {
      name: signatureAlgorithm,
      modulusLength: 2048,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );

it.effect(
  "requires owner Access and same-origin confirmation before issuing a single-use grant",
  () =>
    Effect.gen(function* () {
      const [{ publicKey, privateKey }, otherKey] = yield* Effect.promise(() =>
        Promise.all([makeSigningKey(), makeSigningKey()]),
      );
      const header = encode({ alg: "RS256", kid: "test-key" });
      const assertion = async (claims: Record<string, unknown> = {}, key = privateKey) => {
        const message = `${header}.${encode({
          iss: issuer,
          aud: [audience],
          sub: "owner-id",
          email: owner,
          type: "app",
          iat: 1_700_000_000,
          exp: 4_102_444_800,
          ...claims,
        })}`;
        const signature = await crypto.subtle.sign(signatureAlgorithm, key, Buffer.from(message));
        return `${message}.${Buffer.from(signature).toString("base64url")}`;
      };
      using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        expect(String(url)).toBe(`${issuer}/cdn-cgi/access/certs`);
        return Response.json({
          keys: [{ ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "test-key" }],
        });
      });
      const auth = Context.get(
        yield* Layer.build(layerEnvironmentAuth),
        EnvironmentAuth.EnvironmentAuth,
      );
      const layer = PersonalConnectHttp.layer.pipe(
        Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provide(layerPolicy),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                L3CODE_ACCESS_ISSUER: issuer,
                L3CODE_HOST_ACCESS_AUDIENCE: audience,
                L3CODE_OWNER_EMAIL: owner,
                L3CODE_PUBLIC_ORIGIN: origin,
              },
            }),
          ),
        ),
      );
      const { handler } = yield* Effect.acquireRelease(
        Effect.sync(() => HttpRouter.toWebHandler(layer, { disableLogger: true })),
        (web) => Effect.promise(() => web.dispose()),
      );
      const request = (method: string, token?: string, requestOrigin?: string, state?: string) =>
        Effect.promise(() =>
          handler(
            new Request(
              `${origin}${PERSONAL_CONNECT_PAIR_PATH}${method === "GET" && state ? `?state=${state}` : ""}`,
              {
                method,
                headers: {
                  ...(token ? { "cf-access-jwt-assertion": token } : {}),
                  ...(requestOrigin ? { origin: requestOrigin } : {}),
                  ...(method === "POST" && state ? { [L3CODE_CONNECT_STATE_HEADER]: state } : {}),
                },
              },
            ),
          ),
        );

      const [valid, ...invalidTokens] = yield* Effect.promise(() =>
        Promise.all([
          assertion({ email: owner.toUpperCase() }),
          assertion({ email: "someone@example.test" }),
          assertion({ aud: ["portal-application"] }),
          assertion({ iss: "https://other.cloudflareaccess.com" }),
          assertion({ exp: 1_700_000_001 }),
          assertion({ type: "org" }),
          assertion({ sub: undefined }),
          assertion({}, otherKey.privateKey),
        ] as const),
      );
      for (const invalid of [undefined, ...invalidTokens]) {
        expect((yield* request("POST", invalid, origin)).status).toBe(403);
      }
      expect((yield* request("POST", valid)).status).toBe(403);
      expect((yield* request("POST", valid, "https://other.example.test")).status).toBe(403);

      const confirmation = yield* request("GET", valid);
      expect(confirmation.status).toBe(200);
      expect(yield* Effect.promise(() => confirmation.text())).not.toContain("#token=");
      expect(yield* auth.listPairingLinks()).toHaveLength(0);

      const state = "cdfceea9-8ac2-4ab1-aa61-158814b9f048";
      expect((yield* request("GET", undefined, undefined, state)).status).toBe(403);
      expect((yield* request("POST", valid, "https://other.example.test", state)).status).toBe(403);
      expect((yield* request("POST", valid, origin, "invalid")).status).toBe(400);
      const mobilePage = yield* request("GET", valid, undefined, state);
      expect(mobilePage.headers.get("content-type")).toContain("text/html");
      expect(yield* Effect.promise(() => mobilePage.text())).toContain("window.ReactNativeWebView");
      expect(yield* auth.listPairingLinks()).toHaveLength(0);
      const mobileGrant = yield* request("POST", valid, origin, state);
      expect(mobileGrant.headers.get("cache-control")).toBe("no-store");
      const mobilePayload = (yield* Effect.promise(() => mobileGrant.json())) as {
        pairingUrl: string;
      };
      expect(mobilePayload).toMatchObject({
        state,
        pairingUrl: expect.stringContaining(`${origin}/pair#token=`),
      });
      yield* auth.createBrowserSession(getPairingTokenFromUrl(new URL(mobilePayload.pairingUrl))!, {
        deviceType: "mobile",
      });

      const granted = yield* request("POST", valid, origin);
      expect(granted.status).toBe(200);
      expect(granted.headers.get("cache-control")).toBe("no-store");
      const html = yield* Effect.promise(() => granted.text());
      const link = html.match(/href="(https:[^"]+#token=[^"]+)"/)?.[1];
      expect(link).toBeDefined();
      const url = new URL(link!);
      expect(`${url.origin}${url.pathname}`).toBe(`${origin}/pair`);
      expect(url.search).toBe("");
      const credential = getPairingTokenFromUrl(url)!;

      const client = { deviceType: "desktop" as const };
      yield* auth.createBrowserSession(credential, client);
      expect(yield* auth.createBrowserSession(credential, client).pipe(Effect.exit)).toMatchObject({
        _tag: "Failure",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    }),
);

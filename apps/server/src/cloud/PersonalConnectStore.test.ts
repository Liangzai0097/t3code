import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as PersonalConnectStore from "./PersonalConnectStore.ts";

function makeInMemorySecretStoreLayer() {
  const map = new Map<string, Uint8Array>();
  return Layer.succeed(ServerSecretStore.ServerSecretStore, {
    directory: "/tmp/secrets-test",
    get: (name) => Effect.sync(() => Option.fromNullishOr(map.get(name) ?? null)),
    set: (name, value) =>
      Effect.sync(() => {
        map.set(name, Uint8Array.from(value));
      }),
    create: (name, value) =>
      Effect.sync(() => {
        map.set(name, Uint8Array.from(value));
      }),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name) =>
      Effect.sync(() => {
        map.delete(name);
      }),
  });
}

describe("PersonalConnectStore", () => {
  it.effect("persists config, overwrites env fallback, supports disable and clear", () =>
    Effect.gen(function* () {
      const store = yield* PersonalConnectStore.PersonalConnectStore;
      const initial = yield* store.getResolved;
      assert.strictEqual(initial.source, "unconfigured");
      assert.strictEqual(initial.enabled, false);

      const configured = yield* store.configure({
        label: "Studio Mac",
        hostname: "studio-mac.example.xyz",
        publicOrigin: "https://studio-mac.example.xyz",
        issuer: "https://team.cloudflareaccess.com",
        hostAccessAudience: "aud-123",
        ownerEmail: "Owner@Example.com",
        tunnelId: "tun-1",
        tunnelName: "l3code-studio-mac",
        tunnelCredentialsJson: '{"TunnelID":"tun-1"}',
      });
      assert.strictEqual(configured.source, "persisted");
      assert.strictEqual(configured.enabled, true);
      assert.strictEqual(configured.ownerEmail, "owner@example.com");
      assert.strictEqual(configured.tunnelCredentialsJson, '{"TunnelID":"tun-1"}');
      assert.isNull(configured.tunnelToken);

      const disabled = yield* store.disable();
      assert.strictEqual(disabled.source, "persisted");
      assert.strictEqual(disabled.enabled, false);
      assert.strictEqual(disabled.publicOrigin, "https://studio-mac.example.xyz");

      const cleared = yield* store.disable({ clearConfig: true });
      assert.strictEqual(cleared.source, "unconfigured");
      assert.strictEqual(cleared.enabled, false);
      assert.isNull(cleared.tunnelCredentialsJson);
    }).pipe(
      Effect.provide(
        PersonalConnectStore.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              makeInMemorySecretStoreLayer(),
              ConfigProvider.layer(ConfigProvider.fromUnknown({})),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect("uses L3CODE_* env fallback until persisted config overrides it", () =>
    Effect.gen(function* () {
      const store = yield* PersonalConnectStore.PersonalConnectStore;
      const fromEnv = yield* store.getResolved;
      assert.strictEqual(fromEnv.source, "env");
      assert.strictEqual(fromEnv.enabled, true);
      assert.strictEqual(fromEnv.publicOrigin, "https://env.example.xyz");
      assert.strictEqual(fromEnv.hostname, "env.example.xyz");

      const persisted = yield* store.configure({
        label: "Studio Mac",
        hostname: "studio-mac.example.xyz",
        publicOrigin: "https://studio-mac.example.xyz",
        issuer: "https://team.cloudflareaccess.com",
        ownerEmail: "owner@example.com",
      });
      assert.strictEqual(persisted.source, "persisted");
      assert.strictEqual(persisted.publicOrigin, "https://studio-mac.example.xyz");

      const cleared = yield* store.disable({ clearConfig: true });
      assert.strictEqual(cleared.source, "env");
      assert.strictEqual(cleared.publicOrigin, "https://env.example.xyz");
    }).pipe(
      Effect.provide(
        PersonalConnectStore.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              makeInMemorySecretStoreLayer(),
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  L3CODE_ACCESS_ISSUER: "https://team.cloudflareaccess.com",
                  L3CODE_HOST_ACCESS_AUDIENCE: "aud-env",
                  L3CODE_OWNER_EMAIL: "Owner@Example.com",
                  L3CODE_PUBLIC_ORIGIN: "https://env.example.xyz",
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  );
});

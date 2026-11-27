import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PersonalNotifications from "./PersonalNotifications.ts";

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

describe("PersonalNotifications", () => {
  it.effect("masks configured URLs and dispatches Bark, ntfy, and Webhook tests", () =>
    Effect.gen(function* () {
      const requests: Array<{ url: string; body: unknown }> = [];
      const mockHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          const rawBody =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : null;
          requests.push({
            url: request.url,
            body: rawBody ? JSON.parse(rawBody) : null,
          });
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ ok: true }), { status: 200 }),
            ),
          );
        }),
      );

      const envLayer = Layer.mergeAll(
        makeInMemorySecretStoreLayer(),
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed("env-1" as never),
        } as never),
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          streamDomainEvents: Stream.empty,
          getAgentAwarenessSnapshot: () => Effect.succeed({ threads: [] } as never),
        } as never),
        Layer.succeed(ProjectService.ProjectService, {
          getById: () => Effect.succeed(Option.none() as never),
        } as never),
        mockHttp,
      );

      const program = Effect.gen(function* () {
        const notifications = yield* PersonalNotifications.PersonalNotifications;
        const saved = yield* notifications.updateConfig({
          enabled: true,
          notifyOnCompleted: true,
          notifyOnWaitingForInput: true,
          notifyOnFailed: true,
          barkUrl: "https://api.day.app/supersecret1234",
          ntfyTopicUrl: "https://ntfy.sh/l3code-topic-99",
          webhookUrl: "https://hooks.example.com/notify/abcd",
        });

        assert.isTrue(saved.enabled);
        assert.isTrue(saved.barkConfigured);
        assert.strictEqual(saved.barkUrlPreview, "https://api.day.app/••••1234");
        assert.isTrue(saved.ntfyConfigured);
        assert.strictEqual(saved.ntfyUrlPreview, "https://ntfy.sh/••••c-99");
        assert.isTrue(saved.webhookConfigured);
        assert.strictEqual(saved.webhookUrlPreview, "https://hooks.example.com/••••abcd");

        const result = yield* notifications.sendTest;
        assert.strictEqual(result.deliveries.length, 3);
        assert.isTrue(result.deliveries.every((item) => item.ok));
        assert.strictEqual(requests[0]?.url, "https://api.day.app/supersecret1234");
        assert.strictEqual(requests[1]?.url, "https://ntfy.sh");
        assert.deepStrictEqual(
          (requests[1]?.body as { topic?: string } | undefined)?.topic,
          "l3code-topic-99",
        );
        assert.strictEqual(requests[2]?.url, "https://hooks.example.com/notify/abcd");
      }).pipe(Effect.provide(PersonalNotifications.layer.pipe(Layer.provide(envLayer))));

      yield* program;
    }),
  );
});

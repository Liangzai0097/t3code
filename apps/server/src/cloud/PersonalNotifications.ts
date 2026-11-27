import {
  isListedThreadLineage,
  PersonalNotificationConfigurationError,
  type PersonalNotificationDeliveryOutcome,
  type PersonalNotificationSettings,
  type PersonalNotificationTestResult,
  type PersonalNotificationUpdateInput,
  type Project,
  type ThreadId,
} from "@t3tools/contracts";
import {
  projectThreadAwarenessV2,
  turnItemCanChangeUserWait,
} from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { turnItemUpdateCanEndBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";

const PERSONAL_NOTIFICATIONS_CONFIG_SECRET = "l3code-personal-notifications-config";
const PERSONAL_NOTIFICATIONS_BARK_URL_SECRET = "l3code-personal-notifications-bark-url";
const PERSONAL_NOTIFICATIONS_NTFY_URL_SECRET = "l3code-personal-notifications-ntfy-url";
const PERSONAL_NOTIFICATIONS_WEBHOOK_URL_SECRET = "l3code-personal-notifications-webhook-url";

const NotificationConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  notifyOnCompleted: Schema.Boolean,
  notifyOnWaitingForInput: Schema.Boolean,
  notifyOnFailed: Schema.Boolean,
});
type NotificationConfig = typeof NotificationConfigSchema.Type;

const DEFAULT_CONFIG: NotificationConfig = {
  enabled: false,
  notifyOnCompleted: true,
  notifyOnWaitingForInput: true,
  notifyOnFailed: true,
};

const decodeNotificationConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(NotificationConfigSchema),
);
const encodeNotificationConfig = Schema.encodeSync(Schema.fromJsonString(NotificationConfigSchema));

function parseNotificationUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (
      parsed.protocol !== "https:" &&
      !(parsed.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname))
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function previewNotificationUrl(raw: string | null): string | null {
  if (!raw) return null;
  const parsed = parseNotificationUrl(raw);
  if (!parsed) return null;
  const suffix = raw.slice(-4);
  return `${parsed.origin}/••••${suffix}`;
}

export interface NotificationMessagePayload {
  readonly title: string;
  readonly body: string;
  readonly phase: "completed" | "failed" | "waiting_for_input" | "test";
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
}

export class PersonalNotifications extends Context.Service<
  PersonalNotifications,
  {
    readonly getConfig: Effect.Effect<PersonalNotificationSettings>;
    readonly updateConfig: (
      input: PersonalNotificationUpdateInput,
    ) => Effect.Effect<PersonalNotificationSettings, PersonalNotificationConfigurationError>;
    readonly sendTest: Effect.Effect<
      PersonalNotificationTestResult,
      PersonalNotificationConfigurationError
    >;
    readonly start: Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/cloud/PersonalNotifications") {}

const readSecretString = (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
  name: string,
): Effect.Effect<string | null> =>
  secrets.get(name).pipe(
    Effect.map((bytes) =>
      Option.isSome(bytes) && bytes.value.length > 0 ? new TextDecoder().decode(bytes.value) : null,
    ),
    Effect.orElseSucceed(() => null),
  );

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const httpClient = yield* HttpClient.HttpClient;

  const startedAtMs = (yield* DateTime.now).epochMilliseconds;
  const sentStates = new Map<ThreadId, string>();

  const readChannelUrls = Effect.all([
    readSecretString(secrets, PERSONAL_NOTIFICATIONS_BARK_URL_SECRET),
    readSecretString(secrets, PERSONAL_NOTIFICATIONS_NTFY_URL_SECRET),
    readSecretString(secrets, PERSONAL_NOTIFICATIONS_WEBHOOK_URL_SECRET),
  ]);

  const readFlags: Effect.Effect<NotificationConfig> = readSecretString(
    secrets,
    PERSONAL_NOTIFICATIONS_CONFIG_SECRET,
  ).pipe(
    Effect.map((raw) => {
      if (!raw) return DEFAULT_CONFIG;
      const decoded = decodeNotificationConfig(raw);
      return Option.isSome(decoded) ? decoded.value : DEFAULT_CONFIG;
    }),
  );

  const getConfig: Effect.Effect<PersonalNotificationSettings> = Effect.gen(function* () {
    const [flags, [barkUrl, ntfyUrl, webhookUrl]] = yield* Effect.all([readFlags, readChannelUrls]);
    return {
      ...flags,
      barkConfigured: Boolean(barkUrl),
      barkUrlPreview: previewNotificationUrl(barkUrl),
      ntfyConfigured: Boolean(ntfyUrl),
      ntfyUrlPreview: previewNotificationUrl(ntfyUrl),
      webhookConfigured: Boolean(webhookUrl),
      webhookUrlPreview: previewNotificationUrl(webhookUrl),
    };
  });

  const persistUrlSecret = Effect.fn("PersonalNotifications.persistUrlSecret")(function* (
    secretName: string,
    raw: string | null | undefined,
    channelLabel: string,
  ): Effect.fn.Return<void, PersonalNotificationConfigurationError> {
    if (raw === undefined) return;
    const trimmed = raw?.trim() ?? "";
    if (!trimmed) {
      yield* secrets.remove(secretName).pipe(Effect.ignore);
      return;
    }
    if (!parseNotificationUrl(trimmed)) {
      return yield* new PersonalNotificationConfigurationError({
        message: `${channelLabel} 必须是有效的 https:// 或本地 http:// 地址`,
      });
    }
    yield* secrets
      .set(secretName, new TextEncoder().encode(trimmed))
      .pipe(
        Effect.mapError(
          (error) => new PersonalNotificationConfigurationError({ message: error.message }),
        ),
      );
  });

  const updateConfig: PersonalNotifications["Service"]["updateConfig"] = Effect.fn(
    "PersonalNotifications.updateConfig",
  )(function* (input) {
    const current = yield* readFlags;
    const next: NotificationConfig = {
      enabled: input.enabled ?? current.enabled,
      notifyOnCompleted: input.notifyOnCompleted ?? current.notifyOnCompleted,
      notifyOnWaitingForInput: input.notifyOnWaitingForInput ?? current.notifyOnWaitingForInput,
      notifyOnFailed: input.notifyOnFailed ?? current.notifyOnFailed,
    };
    yield* persistUrlSecret(PERSONAL_NOTIFICATIONS_BARK_URL_SECRET, input.barkUrl, "Bark URL");
    yield* persistUrlSecret(
      PERSONAL_NOTIFICATIONS_NTFY_URL_SECRET,
      input.ntfyTopicUrl,
      "ntfy Topic URL",
    );
    yield* persistUrlSecret(
      PERSONAL_NOTIFICATIONS_WEBHOOK_URL_SECRET,
      input.webhookUrl,
      "Webhook URL",
    );
    yield* secrets
      .set(
        PERSONAL_NOTIFICATIONS_CONFIG_SECRET,
        new TextEncoder().encode(encodeNotificationConfig(next)),
      )
      .pipe(
        Effect.mapError(
          (error) => new PersonalNotificationConfigurationError({ message: error.message }),
        ),
      );
    return yield* getConfig;
  });

  const postJson = (
    channel: PersonalNotificationDeliveryOutcome["channel"],
    url: string,
    body: unknown,
  ): Effect.Effect<PersonalNotificationDeliveryOutcome> =>
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyJsonUnsafe(body),
      httpClient.execute,
      Effect.scoped,
      Effect.timeout("10 seconds"),
      Effect.map((response) => ({
        channel,
        ok: response.status >= 200 && response.status < 300,
        statusCode: response.status,
        error: response.status >= 200 && response.status < 300 ? null : `HTTP ${response.status}`,
      })),
      Effect.catch((error) =>
        Effect.succeed({
          channel,
          ok: false,
          statusCode: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    );

  const sendToChannels = Effect.fn("PersonalNotifications.sendToChannels")(function* (
    payload: NotificationMessagePayload,
  ) {
    const [barkUrl, ntfyUrl, webhookUrl] = yield* readChannelUrls;
    const deliveries: Effect.Effect<PersonalNotificationDeliveryOutcome>[] = [];

    if (barkUrl) {
      deliveries.push(
        postJson("bark", barkUrl.replace(/\/+$/, ""), {
          title: payload.title,
          body: payload.body,
          group: "L3code",
          isArchive: 1,
        }),
      );
    }

    if (ntfyUrl) {
      const parsed = new URL(ntfyUrl);
      const segments = parsed.pathname.split("/").filter(Boolean);
      const topic = segments.at(-1);
      if (topic) {
        const basePath = segments.slice(0, -1).join("/");
        const publishUrl = `${parsed.origin}${basePath ? `/${basePath}` : ""}`;
        deliveries.push(
          postJson("ntfy", publishUrl, {
            topic,
            title: payload.title,
            message: payload.body,
            priority: payload.phase === "waiting_for_input" ? 4 : 3,
            tags: payload.phase === "failed" ? ["warning"] : ["robot"],
          }),
        );
      }
    }

    if (webhookUrl) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      deliveries.push(
        postJson("webhook", webhookUrl, {
          event: "l3code.notification",
          phase: payload.phase,
          title: payload.title,
          body: payload.body,
          environmentId: payload.environmentId,
          threadId: payload.threadId,
          projectId: payload.projectId,
          timestamp: nowIso,
          msg_type: "text",
          content: { text: `${payload.title}\n${payload.body}` },
        }),
      );
    }

    if (deliveries.length === 0) return [] as ReadonlyArray<PersonalNotificationDeliveryOutcome>;
    return yield* Effect.all(deliveries, { concurrency: 3 });
  });

  const sendTest: PersonalNotifications["Service"]["sendTest"] = Effect.gen(function* () {
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const deliveries = yield* sendToChannels({
      title: "L3code 测试通知",
      body: "当你离开电脑时，任务完成、失败或需要审批会推送到这里。",
      phase: "test",
      environmentId,
      threadId: null,
      projectId: null,
    });
    if (deliveries.length === 0) {
      return yield* new PersonalNotificationConfigurationError({
        message: "请先至少配置一个推送通道（Bark / ntfy / Webhook）",
      });
    }
    return { deliveries };
  });

  const processThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const flags = yield* readFlags;
    if (!flags.enabled) return;

    const snapshot = yield* threads.getAgentAwarenessSnapshot(threadId);
    const thread: AgentAwarenessThread | null = snapshot.threads[0] ?? null;
    if (!thread || thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) {
      sentStates.delete(threadId);
      return;
    }

    const project = yield* projects.getById(thread.projectId);
    if (Option.isNone(project)) return;
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const awareness = projectThreadAwarenessV2({
      environmentId,
      project: project.value,
      thread,
    });
    if (!awareness) return;

    let phase: NotificationMessagePayload["phase"] | null = null;
    if (awareness.phase === "completed" && flags.notifyOnCompleted) {
      const completedAt = thread.latestRunCompletedAt
        ? DateTime.toEpochMillis(thread.latestRunCompletedAt)
        : 0;
      if (completedAt <= startedAtMs || isSnoozed(thread, completedAt)) return;
      phase = "completed";
    } else if (awareness.phase === "failed" && flags.notifyOnFailed) {
      const completedAt = thread.latestRunCompletedAt
        ? DateTime.toEpochMillis(thread.latestRunCompletedAt)
        : 0;
      if (completedAt <= startedAtMs) return;
      phase = "failed";
    } else if (
      (awareness.phase === "waiting_for_approval" || awareness.phase === "waiting_for_input") &&
      flags.notifyOnWaitingForInput
    ) {
      phase = "waiting_for_input";
    }

    if (!phase) {
      if (awareness.phase === "running") {
        sentStates.delete(threadId);
      }
      return;
    }

    const dedupeKey = `${phase}:${String(thread.updatedAt)}`;
    if (sentStates.get(threadId) === dedupeKey) return;
    sentStates.set(threadId, dedupeKey);

    const projectName = (project.value as Project).title || "Workspace";
    const threadTitle = awareness.threadTitle || "任务会话";
    const title =
      phase === "waiting_for_input"
        ? `等待你的确认 · ${projectName}`
        : phase === "failed"
          ? `任务执行失败 · ${projectName}`
          : `任务已完成 · ${projectName}`;
    const body = awareness.detail ? `${threadTitle}\n${awareness.detail}` : threadTitle;

    yield* sendToChannels({
      title,
      body,
      phase,
      environmentId,
      threadId,
      projectId: thread.projectId,
    });
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    processThread(threadId).pipe(Effect.ignore),
  );

  const start = Effect.suspend(() =>
    forkParked(
      Stream.runForEach(threads.streamDomainEvents, (event) => {
        if (
          event.type === "run.updated" ||
          event.type === "runtime-request.updated" ||
          event.type === "thread.settled" ||
          (event.type === "turn-item.updated" &&
            typeof event.payload === "object" &&
            event.payload !== null &&
            "type" in event.payload &&
            "status" in event.payload &&
            (turnItemUpdateCanEndBackgroundWork(event.payload as never) ||
              turnItemCanChangeUserWait(event.payload as never)))
        ) {
          return worker.enqueue(event.threadId);
        }
        return Effect.void;
      }),
    ),
  ).pipe(Effect.asVoid);

  return PersonalNotifications.of({
    getConfig,
    updateConfig,
    sendTest,
    start,
  });
});

export const layer = Layer.effect(PersonalNotifications, make);

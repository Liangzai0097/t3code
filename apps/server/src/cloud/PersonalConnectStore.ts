import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  PersonalConnectConfigurationError,
  type PersonalConnectConfigureInput,
  type PersonalConnectConfigSource,
} from "@t3tools/contracts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const PERSONAL_CONNECT_CONFIG_SECRET = "l3code-personal-connect-config";
const PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET = "l3code-personal-connect-tunnel-token";
const PERSONAL_CONNECT_TUNNEL_CREDS_SECRET = "l3code-personal-connect-tunnel-creds";

const PersistedPersonalConnectConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  label: Schema.NullOr(Schema.String),
  hostname: Schema.NullOr(Schema.String),
  publicOrigin: Schema.String,
  issuer: Schema.String,
  hostAccessAudience: Schema.NullOr(Schema.String),
  ownerEmail: Schema.String,
  tunnelId: Schema.NullOr(Schema.String),
  tunnelName: Schema.NullOr(Schema.String),
});
type PersistedPersonalConnectConfig = typeof PersistedPersonalConnectConfigSchema.Type;

const decodePersistedJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedPersonalConnectConfigSchema),
);
const encodePersistedJson = Schema.encodeSync(
  Schema.fromJsonString(PersistedPersonalConnectConfigSchema),
);

export interface ResolvedPersonalConnectConfig {
  readonly source: PersonalConnectConfigSource;
  readonly enabled: boolean;
  readonly label: string | null;
  readonly hostname: string | null;
  readonly publicOrigin: string | null;
  readonly issuer: string | null;
  readonly hostAccessAudience: string | null;
  readonly ownerEmail: string | null;
  readonly tunnelId: string | null;
  readonly tunnelName: string | null;
  readonly tunnelToken: string | null;
  readonly tunnelCredentialsJson: string | null;
}

const envConfiguration = Config.option(
  Config.all({
    issuer: Config.NonEmptyString("L3CODE_ACCESS_ISSUER"),
    audience: Config.NonEmptyString("L3CODE_HOST_ACCESS_AUDIENCE"),
    ownerEmail: Config.NonEmptyString("L3CODE_OWNER_EMAIL"),
    publicOrigin: Config.NonEmptyString("L3CODE_PUBLIC_ORIGIN"),
  }),
);

function parseHttpOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (
      parsed.protocol !== "https:" &&
      !(parsed.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname))
    ) {
      return null;
    }
    if (parsed.pathname !== "/" && parsed.pathname !== "") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export class PersonalConnectStore extends Context.Service<
  PersonalConnectStore,
  {
    readonly getResolved: Effect.Effect<ResolvedPersonalConnectConfig>;
    readonly configure: (
      input: PersonalConnectConfigureInput,
    ) => Effect.Effect<ResolvedPersonalConnectConfig, PersonalConnectConfigurationError>;
    readonly disable: (options?: {
      readonly clearConfig?: boolean;
    }) => Effect.Effect<ResolvedPersonalConnectConfig>;
    readonly changes: Stream.Stream<ResolvedPersonalConnectConfig>;
  }
>()("t3/cloud/PersonalConnectStore") {}

const EMPTY_RESOLVED: ResolvedPersonalConnectConfig = {
  source: "unconfigured",
  enabled: false,
  label: null,
  hostname: null,
  publicOrigin: null,
  issuer: null,
  hostAccessAudience: null,
  ownerEmail: null,
  tunnelId: null,
  tunnelName: null,
  tunnelToken: null,
  tunnelCredentialsJson: null,
};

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
  const envFallback = yield* envConfiguration.pipe(Effect.orElseSucceed(() => Option.none()));
  const pubsub = yield* PubSub.unbounded<ResolvedPersonalConnectConfig>();

  const getResolved: Effect.Effect<ResolvedPersonalConnectConfig> = Effect.gen(function* () {
    const [configRaw, tunnelToken, tunnelCredentialsJson] = yield* Effect.all([
      readSecretString(secrets, PERSONAL_CONNECT_CONFIG_SECRET),
      readSecretString(secrets, PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET),
      readSecretString(secrets, PERSONAL_CONNECT_TUNNEL_CREDS_SECRET),
    ]);

    if (configRaw !== null) {
      const decoded = decodePersistedJson(configRaw);
      if (Option.isSome(decoded)) {
        const persisted = decoded.value;
        return {
          source: "persisted",
          enabled: persisted.enabled,
          label: persisted.label,
          hostname: persisted.hostname,
          publicOrigin: persisted.publicOrigin,
          issuer: persisted.issuer,
          hostAccessAudience: persisted.hostAccessAudience,
          ownerEmail: persisted.ownerEmail,
          tunnelId: persisted.tunnelId,
          tunnelName: persisted.tunnelName,
          tunnelToken,
          tunnelCredentialsJson,
        } satisfies ResolvedPersonalConnectConfig;
      }
    }

    if (Option.isSome(envFallback)) {
      const env = envFallback.value;
      const publicOrigin = parseHttpOrigin(env.publicOrigin);
      const issuer = parseHttpOrigin(env.issuer);
      const hostname = publicOrigin ? new URL(publicOrigin).hostname : null;
      return {
        source: "env",
        enabled: true,
        label: hostname,
        hostname,
        publicOrigin,
        issuer,
        hostAccessAudience: env.audience.trim(),
        ownerEmail: env.ownerEmail.trim().toLowerCase(),
        tunnelId: null,
        tunnelName: null,
        tunnelToken: null,
        tunnelCredentialsJson: null,
      } satisfies ResolvedPersonalConnectConfig;
    }

    return EMPTY_RESOLVED;
  });

  const configure: PersonalConnectStore["Service"]["configure"] = Effect.fn(
    "PersonalConnectStore.configure",
  )(function* (input) {
    const publicOrigin = parseHttpOrigin(input.publicOrigin);
    if (!publicOrigin) {
      return yield* new PersonalConnectConfigurationError({
        message: "publicOrigin 必须是有效的 https:// 或本地 http:// 源地址",
      });
    }
    const issuer = parseHttpOrigin(input.issuer);
    if (!issuer) {
      return yield* new PersonalConnectConfigurationError({
        message: "issuer 必须是有效的 Cloudflare Access 域名",
      });
    }
    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    if (!ownerEmail.includes("@")) {
      return yield* new PersonalConnectConfigurationError({
        message: "ownerEmail 格式无效",
      });
    }

    const current = yield* getResolved;
    const hostname =
      input.hostname !== undefined
        ? input.hostname?.trim().toLowerCase() || null
        : (current.hostname ?? new URL(publicOrigin).hostname);
    const label =
      input.label !== undefined ? input.label?.trim() || hostname : (current.label ?? hostname);
    const hostAccessAudience =
      input.hostAccessAudience !== undefined
        ? input.hostAccessAudience?.trim() || null
        : current.hostAccessAudience;
    const tunnelId =
      input.tunnelId !== undefined ? input.tunnelId?.trim() || null : current.tunnelId;
    const tunnelName =
      input.tunnelName !== undefined ? input.tunnelName?.trim() || null : current.tunnelName;

    const persisted: PersistedPersonalConnectConfig = {
      enabled: input.enabled ?? true,
      label: label ?? null,
      hostname,
      publicOrigin,
      issuer,
      hostAccessAudience,
      ownerEmail,
      tunnelId,
      tunnelName,
    };

    const encoder = new TextEncoder();
    yield* secrets
      .set(PERSONAL_CONNECT_CONFIG_SECRET, encoder.encode(encodePersistedJson(persisted)))
      .pipe(
        Effect.mapError(
          (error) => new PersonalConnectConfigurationError({ message: error.message }),
        ),
      );

    if (input.clearTunnelAuth) {
      yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET).pipe(Effect.ignore);
      yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_CREDS_SECRET).pipe(Effect.ignore);
    } else {
      if (input.tunnelCredentialsJson !== undefined) {
        const creds = input.tunnelCredentialsJson?.trim() ?? "";
        if (creds) {
          yield* secrets
            .set(PERSONAL_CONNECT_TUNNEL_CREDS_SECRET, encoder.encode(creds))
            .pipe(
              Effect.mapError(
                (error) => new PersonalConnectConfigurationError({ message: error.message }),
              ),
            );
          yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET).pipe(Effect.ignore);
        } else {
          yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_CREDS_SECRET).pipe(Effect.ignore);
        }
      }
      if (input.tunnelToken !== undefined) {
        const token = input.tunnelToken?.trim() ?? "";
        if (token) {
          yield* secrets
            .set(PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET, encoder.encode(token))
            .pipe(
              Effect.mapError(
                (error) => new PersonalConnectConfigurationError({ message: error.message }),
              ),
            );
          yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_CREDS_SECRET).pipe(Effect.ignore);
        } else {
          yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET).pipe(Effect.ignore);
        }
      }
    }

    const resolved = yield* getResolved;
    yield* PubSub.publish(pubsub, resolved);
    return resolved;
  });

  const disable: PersonalConnectStore["Service"]["disable"] = Effect.fn(
    "PersonalConnectStore.disable",
  )(function* (options) {
    if (options?.clearConfig) {
      yield* secrets.remove(PERSONAL_CONNECT_CONFIG_SECRET).pipe(Effect.ignore);
      yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_TOKEN_SECRET).pipe(Effect.ignore);
      yield* secrets.remove(PERSONAL_CONNECT_TUNNEL_CREDS_SECRET).pipe(Effect.ignore);
    } else {
      const current = yield* getResolved;
      const persisted: PersistedPersonalConnectConfig = {
        enabled: false,
        label: current.label,
        hostname: current.hostname,
        publicOrigin: current.publicOrigin ?? "",
        issuer: current.issuer ?? "",
        hostAccessAudience: current.hostAccessAudience,
        ownerEmail: current.ownerEmail ?? "",
        tunnelId: current.tunnelId,
        tunnelName: current.tunnelName,
      };
      if (persisted.publicOrigin && persisted.issuer && persisted.ownerEmail) {
        yield* secrets
          .set(
            PERSONAL_CONNECT_CONFIG_SECRET,
            new TextEncoder().encode(encodePersistedJson(persisted)),
          )
          .pipe(Effect.ignore);
      }
    }

    const resolved = yield* getResolved;
    yield* PubSub.publish(pubsub, resolved);
    return resolved;
  });

  return PersonalConnectStore.of({
    getResolved,
    configure,
    disable,
    changes: Stream.fromPubSub(pubsub),
  });
});

export const layer = Layer.effect(PersonalConnectStore, make);

import {
  createPersonalConnectAccessVerifier,
  personalConnectOrigin,
} from "@t3tools/shared/personalConnect";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as PersonalConnectStore from "./PersonalConnectStore.ts";

const configuration = Config.option(
  Config.all({
    issuer: Config.NonEmptyString("L3CODE_ACCESS_ISSUER"),
    audience: Config.NonEmptyString("L3CODE_HOST_ACCESS_AUDIENCE"),
    ownerEmail: Config.NonEmptyString("L3CODE_OWNER_EMAIL"),
    publicOrigin: Config.NonEmptyString("L3CODE_PUBLIC_ORIGIN"),
  }),
);

type PairingResult =
  | { readonly status: "disabled" | "denied" | "confirm" | "unavailable" }
  | { readonly status: "issued"; readonly url: URL };

export class PersonalConnect extends Context.Service<
  PersonalConnect,
  {
    readonly pair: (input: {
      readonly assertion: string | undefined;
      readonly requestOrigin: string | undefined;
      readonly issue: boolean;
    }) => Effect.Effect<PairingResult>;
  }
>()("t3/cloud/PersonalConnect") {}

const make = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const envSettings = Option.getOrUndefined(yield* configuration);
  const storeOption = yield* Effect.serviceOption(PersonalConnectStore.PersonalConnectStore);

  let cachedKey: string | null = null;
  let cachedVerifier: ReturnType<typeof createPersonalConnectAccessVerifier> = null;
  const getVerifier = (config: {
    readonly issuer: string;
    readonly audience: string;
    readonly ownerEmail: string;
  }) => {
    const key = `${config.issuer}|${config.audience}|${config.ownerEmail}`;
    if (key !== cachedKey) {
      cachedKey = key;
      cachedVerifier = createPersonalConnectAccessVerifier(config);
    }
    return cachedVerifier;
  };

  const resolveActiveConfig = Effect.gen(function* () {
    if (Option.isSome(storeOption)) {
      const resolved = yield* storeOption.value.getResolved;
      if (!resolved.enabled) return null;
      const publicOrigin = personalConnectOrigin(resolved.publicOrigin ?? undefined);
      const verify =
        resolved.issuer && resolved.hostAccessAudience && resolved.ownerEmail
          ? getVerifier({
              issuer: resolved.issuer,
              audience: resolved.hostAccessAudience,
              ownerEmail: resolved.ownerEmail,
            })
          : null;
      return publicOrigin && verify ? { publicOrigin, verify } : null;
    }
    const publicOrigin = personalConnectOrigin(envSettings?.publicOrigin);
    const verify = envSettings ? getVerifier(envSettings) : null;
    return publicOrigin && verify ? { publicOrigin, verify } : null;
  });

  const pair = Effect.fn("PersonalConnect.pair")(function* (input: {
    readonly assertion: string | undefined;
    readonly requestOrigin: string | undefined;
    readonly issue: boolean;
  }): Effect.fn.Return<PairingResult> {
    if (!ManagedLimits.allowsConnect(policy)) {
      return { status: "disabled" };
    }
    const active = yield* resolveActiveConfig;
    if (!active) {
      return { status: "disabled" };
    }
    if (input.issue && input.requestOrigin !== active.publicOrigin.origin) {
      return { status: "denied" };
    }
    if (!(yield* Effect.promise(() => active.verify(input.assertion)))) {
      return { status: "denied" };
    }
    if (!input.issue) return { status: "confirm" };

    return yield* auth
      .createPairingLink({ ttl: Duration.minutes(5), label: "L3code Connect" })
      .pipe(
        Effect.map((link) => ({
          status: "issued" as const,
          url: setPairingTokenOnUrl(new URL("/pair", active.publicOrigin), link.credential),
        })),
        Effect.orElseSucceed(() => ({ status: "unavailable" as const })),
      );
  });

  return PersonalConnect.of({ pair });
});

export const layer = Layer.effect(PersonalConnect, make);

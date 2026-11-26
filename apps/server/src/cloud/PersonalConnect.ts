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
  const settings = Option.getOrUndefined(yield* configuration);
  const publicOrigin = personalConnectOrigin(settings?.publicOrigin);
  const verify = settings && createPersonalConnectAccessVerifier(settings);

  const pair = Effect.fn("PersonalConnect.pair")(function* (input: {
    readonly assertion: string | undefined;
    readonly requestOrigin: string | undefined;
    readonly issue: boolean;
  }): Effect.fn.Return<PairingResult> {
    if (!publicOrigin || !verify || !ManagedLimits.allowsConnect(policy)) {
      return { status: "disabled" };
    }
    if (input.issue && input.requestOrigin !== publicOrigin.origin) return { status: "denied" };
    if (!(yield* Effect.promise(() => verify(input.assertion)))) return { status: "denied" };
    if (!input.issue) return { status: "confirm" };

    return yield* auth
      .createPairingLink({ ttl: Duration.minutes(5), label: "L3code Connect" })
      .pipe(
        Effect.map((link) => ({
          status: "issued" as const,
          url: setPairingTokenOnUrl(new URL("/pair", publicOrigin), link.credential),
        })),
        Effect.orElseSucceed(() => ({ status: "unavailable" as const })),
      );
  });

  return PersonalConnect.of({ pair });
});

export const layer = Layer.effect(PersonalConnect, make);

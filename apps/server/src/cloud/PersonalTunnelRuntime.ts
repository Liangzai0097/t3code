import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import type {
  PersonalConnectTunnelMode,
  PersonalConnectTunnelRuntimeStatus,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { forkParked } from "../serverActivation.ts";
import * as PersonalConnectStore from "./PersonalConnectStore.ts";

export interface PersonalTunnelRuntimeSnapshot {
  readonly tunnelMode: PersonalConnectTunnelMode;
  readonly tunnelRuntimeStatus: PersonalConnectTunnelRuntimeStatus;
  readonly tunnelProtocol: string | null;
  readonly tunnelFailureReason: string | null;
  readonly localPort: number | null;
  readonly relayClientAvailable: boolean;
  readonly relayClientVersion: string | null;
}

interface ActiveProcess {
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
  readonly configKey: string;
  readonly protocol: Ref.Ref<string | null>;
  readonly connected: Deferred.Deferred<void>;
}

const TUNNEL_PROTOCOL_REGEX = /\bprotocol=(\w+)/u;

function resolveDesiredTunnel(config: PersonalConnectStore.ResolvedPersonalConnectConfig): {
  readonly mode: PersonalConnectTunnelMode;
  readonly key: string;
} {
  if (!config.enabled) return { mode: "none", key: "" };
  if (config.tunnelCredentialsJson && config.tunnelId) {
    return {
      mode: "credentials",
      key: `creds:${config.tunnelId}:${config.tunnelCredentialsJson}`,
    };
  }
  if (config.tunnelToken) {
    return {
      mode: "token",
      key: `token:${config.tunnelToken}`,
    };
  }
  return { mode: "none", key: "" };
}

export class PersonalTunnelRuntime extends Context.Service<
  PersonalTunnelRuntime,
  {
    readonly startForLocalOrigin: (localOrigin: string) => Effect.Effect<void, never, Scope.Scope>;
    readonly reconcile: Effect.Effect<void>;
    readonly getSnapshot: Effect.Effect<PersonalTunnelRuntimeSnapshot>;
  }
>()("t3/cloud/PersonalTunnelRuntime") {}

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const relayClient = yield* RelayClient.RelayClient;
  const store = yield* PersonalConnectStore.PersonalConnectStore;
  const hostEnv = yield* HostProcess.Environment;
  const connectAllowed = ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy);
  const scope = yield* Effect.scope;
  const reconcileSemaphore = yield* Semaphore.make(1);

  const localOriginRef = yield* Ref.make<string | null>(null);
  const activeRef = yield* Ref.make<ActiveProcess | null>(null);
  const statusRef = yield* Ref.make<{
    readonly status: PersonalConnectTunnelRuntimeStatus;
    readonly protocol: string | null;
    readonly failureReason: string | null;
  }>({
    status: "disabled",
    protocol: null,
    failureReason: null,
  });
  const installInFlightRef = yield* Ref.make(false);

  const stopActive = Effect.gen(function* () {
    const previous = yield* Ref.getAndSet(activeRef, null);
    if (!previous) return;
    yield* Scope.close(previous.scope, Exit.void).pipe(Effect.ignore);
  });

  yield* Effect.addFinalizer(() => stopActive);

  let triggerReconcileAsync: Effect.Effect<void> = Effect.void;

  const installInBackground: Effect.Effect<void> = Effect.gen(function* () {
    if (yield* Ref.getAndSet(installInFlightRef, true)) return;
    yield* relayClient.install.pipe(
      Effect.andThen(triggerReconcileAsync),
      Effect.catch((error) =>
        Ref.set(statusRef, {
          status: "not-installed",
          protocol: null,
          failureReason: String(error),
        }),
      ),
      Effect.ensuring(Ref.set(installInFlightRef, false)),
    );
  }).pipe(Effect.forkIn(scope), Effect.asVoid);

  const reconcile: Effect.Effect<void> = reconcileSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const localOrigin = yield* Ref.get(localOriginRef);
      const config = yield* store.getResolved;
      const desired = resolveDesiredTunnel(config);

      if (!connectAllowed || !localOrigin || desired.mode === "none") {
        yield* stopActive;
        yield* Ref.set(statusRef, {
          status: "disabled",
          protocol: null,
          failureReason: null,
        });
        return;
      }

      const fullKey = `${desired.key}@${localOrigin}`;
      const existing = yield* Ref.get(activeRef);
      if (existing && existing.configKey === fullKey) {
        const running = yield* existing.child.isRunning.pipe(Effect.orElseSucceed(() => false));
        if (running) return;
      }

      yield* stopActive;

      const executable = yield* relayClient.resolve;
      if (executable.status !== "available") {
        if (executable.status === "missing") {
          yield* installInBackground;
        }
        yield* Ref.set(statusRef, {
          status: executable.status === "unsupported" ? "unsupported-platform" : "not-installed",
          protocol: null,
          failureReason:
            executable.status === "unsupported"
              ? `当前平台 ${executable.platform}-${executable.arch} 不支持自动安装 cloudflared。`
              : "正在自动下载 cloudflared 隧道组件…",
        });
        return;
      }

      const args = [
        "tunnel",
        "--no-autoupdate",
        "--loglevel",
        "info",
        "--output",
        "default",
        "--metrics",
        "127.0.0.1:0",
      ];
      const extraEnv: Record<string, string> = {};
      if (desired.mode === "credentials" && config.tunnelCredentialsJson && config.tunnelId) {
        args.push("--url", localOrigin, "run", config.tunnelId);
        extraEnv.TUNNEL_CRED_CONTENTS = config.tunnelCredentialsJson;
      } else if (config.tunnelToken) {
        args.push("run");
        extraEnv.TUNNEL_TOKEN = config.tunnelToken;
      } else {
        yield* Ref.set(statusRef, {
          status: "disabled",
          protocol: null,
          failureReason: null,
        });
        return;
      }

      const procScope = yield* Scope.make("sequential");
      const childExit = yield* spawner
        .spawn(
          ChildProcess.make(executable.executablePath, args, {
            detached: false,
            env: {
              ...hostEnv,
              ...extraEnv,
            },
            shell: false,
            stderr: "pipe",
            stdout: "pipe",
          }),
        )
        .pipe(Effect.provideService(Scope.Scope, procScope), Effect.exit);

      if (Exit.isFailure(childExit)) {
        yield* Scope.close(procScope, Exit.void).pipe(Effect.ignore);
        yield* Ref.set(statusRef, {
          status: "spawn-failed",
          protocol: null,
          failureReason: Cause.pretty(childExit.cause),
        });
        return;
      }

      const child = childExit.value;
      const protocolRef = yield* Ref.make<string | null>(null);
      const connectedDeferred = yield* Deferred.make<void>();
      const active: ActiveProcess = {
        child,
        scope: procScope,
        configKey: fullKey,
        protocol: protocolRef,
        connected: connectedDeferred,
      };
      yield* Ref.set(activeRef, active);
      yield* Ref.set(statusRef, {
        status: "connecting",
        protocol: null,
        failureReason: null,
      });

      yield* child.all.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => {
          if (/\bRegistered tunnel connection\b/iu.test(line)) {
            const protocol = TUNNEL_PROTOCOL_REGEX.exec(line)?.[1] ?? null;
            return Ref.set(protocolRef, protocol).pipe(
              Effect.andThen(Deferred.succeed(connectedDeferred, undefined)),
              Effect.andThen(
                Ref.set(statusRef, {
                  status: "running",
                  protocol,
                  failureReason: null,
                }),
              ),
            );
          }
          return Effect.void;
        }),
        Effect.ignore,
        Effect.forkIn(procScope),
      );

      yield* child.exitCode.pipe(
        Effect.result,
        Effect.flatMap((result) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(activeRef);
            if (current !== active) return;
            yield* Ref.set(activeRef, null);
            yield* Ref.set(statusRef, {
              status: "spawn-failed",
              protocol: null,
              failureReason: Result.isSuccess(result)
                ? `cloudflared exited (${String(result.success)})`
                : "cloudflared exited unexpectedly",
            });
            yield* Effect.sleep(Duration.seconds(5));
            yield* triggerReconcileAsync;
          }),
        ),
        Effect.ignore,
        Effect.forkIn(procScope),
      );
    }),
  );

  triggerReconcileAsync = reconcile;

  const startForLocalOrigin: PersonalTunnelRuntime["Service"]["startForLocalOrigin"] = Effect.fn(
    "PersonalTunnelRuntime.startForLocalOrigin",
  )(function* (localOrigin) {
    yield* Ref.set(localOriginRef, localOrigin);
    yield* forkParked(
      store.changes.pipe(
        Stream.runForEach(() => reconcile),
        Effect.ignore,
      ),
    );
    yield* forkParked(reconcile);
  });

  const getSnapshot: PersonalTunnelRuntime["Service"]["getSnapshot"] = Effect.gen(function* () {
    const [origin, status, executable] = yield* Effect.all([
      Ref.get(localOriginRef),
      Ref.get(statusRef),
      relayClient.resolve,
    ]);
    const config = yield* store.getResolved;
    const desired = resolveDesiredTunnel(config);
    const parsedPort = origin ? Number(new URL(origin).port) : NaN;
    return {
      tunnelMode: desired.mode,
      tunnelRuntimeStatus: status.status,
      tunnelProtocol: status.protocol,
      tunnelFailureReason: status.failureReason,
      localPort: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : null,
      relayClientAvailable: executable.status === "available",
      relayClientVersion:
        executable.status === "available" ? executable.version : (executable.version ?? null),
    };
  });

  return PersonalTunnelRuntime.of({
    startForLocalOrigin,
    reconcile,
    getSnapshot,
  });
});

export const layer = Layer.effect(PersonalTunnelRuntime, make);

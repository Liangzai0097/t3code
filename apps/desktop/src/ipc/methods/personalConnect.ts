import {
  DesktopBackgroundStateSchema,
  DesktopPersonalConnectProvisionInputSchema,
  DesktopPersonalConnectProvisionResultSchema,
  DesktopPersonalConnectSignInInputSchema,
  DesktopPersonalConnectSignInResultSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopBackgroundTray from "../../cloud/DesktopBackgroundTray.ts";
import * as DesktopPersonalConnect from "../../cloud/DesktopPersonalConnect.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getBackgroundState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_BACKGROUND_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopBackgroundStateSchema,
  handler: Effect.fn("desktop.ipc.background.getState")(function* () {
    const trayOption = yield* Effect.serviceOption(DesktopBackgroundTray.DesktopBackgroundTray);
    if (Option.isSome(trayOption)) {
      return yield* trayOption.value.getState;
    }
    const settings = yield* (yield* DesktopAppSettings.DesktopAppSettings).get;
    return {
      keepRunningInBackground: settings.keepRunningInBackground,
      supported: false,
      trayActive: false,
    };
  }),
});

export const setKeepRunningInBackground = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopBackgroundStateSchema,
  handler: Effect.fn("desktop.ipc.background.setKeepRunning")(function* (enabled) {
    const trayOption = yield* Effect.serviceOption(DesktopBackgroundTray.DesktopBackgroundTray);
    if (Option.isSome(trayOption)) {
      return yield* trayOption.value.setKeepRunningInBackground(enabled);
    }
    const change = yield* (yield* DesktopAppSettings.DesktopAppSettings).setKeepRunningInBackground(
      enabled,
    );
    return {
      keepRunningInBackground: change.settings.keepRunningInBackground,
      supported: false,
      trayActive: false,
    };
  }),
});

export const personalConnectSignIn = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PERSONAL_CONNECT_SIGN_IN_CHANNEL,
  payload: Schema.optionalKey(DesktopPersonalConnectSignInInputSchema),
  result: DesktopPersonalConnectSignInResultSchema,
  handler: Effect.fn("desktop.ipc.personalConnect.signIn")(function* (input) {
    const personalConnect = yield* Effect.serviceOption(
      DesktopPersonalConnect.DesktopPersonalConnect,
    );
    if (Option.isNone(personalConnect)) {
      return { status: "error", message: "L3code Connect 桌面端服务尚未初始化。" } as const;
    }
    return yield* personalConnect.value.signIn(input);
  }),
});

export const personalConnectProvisionHost = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PERSONAL_CONNECT_PROVISION_HOST_CHANNEL,
  payload: DesktopPersonalConnectProvisionInputSchema,
  result: DesktopPersonalConnectProvisionResultSchema,
  handler: Effect.fn("desktop.ipc.personalConnect.provisionHost")(function* (input) {
    const personalConnect = yield* Effect.serviceOption(
      DesktopPersonalConnect.DesktopPersonalConnect,
    );
    if (Option.isNone(personalConnect)) {
      return { status: "error", message: "L3code Connect 桌面端服务尚未初始化。" } as const;
    }
    return yield* personalConnect.value.provisionHost(input);
  }),
});

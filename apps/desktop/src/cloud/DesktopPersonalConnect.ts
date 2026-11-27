import type {
  DesktopPersonalConnectPairingEntry,
  DesktopPersonalConnectProvisionInput,
  DesktopPersonalConnectProvisionResult,
  DesktopPersonalConnectSignInInput,
  DesktopPersonalConnectSignInResult,
} from "@t3tools/contracts";
import {
  L3CODE_CONNECT_ACCESS_URL,
  L3CODE_CONNECT_MOBILE_PATH,
  L3CODE_CONNECT_PAIR_PATH,
  L3CODE_CONNECT_PROVISION_PAGE_PATH,
  L3CODE_CONNECT_URL,
} from "@t3tools/shared/appLinks";
import {
  normalizePersonalConnectDeviceSlug,
  parsePersonalConnectDeviceList,
  type PersonalConnectDeviceEntry,
  type PersonalConnectProvisionedHostConfig,
} from "@t3tools/shared/personalConnectProtocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";

const PERSONAL_CONNECT_PARTITION = "persist:l3code-personal-connect";
const PERSONAL_CONNECT_BRIDGE_CHANNEL = "desktop:personal-connect-bridge-message";
const PORTAL_ORIGIN = new URL(L3CODE_CONNECT_URL).origin;
const ACCESS_ORIGIN = new URL(L3CODE_CONNECT_ACCESS_URL).origin;
const PORTAL_ZONE_SUFFIX = `.${new URL(L3CODE_CONNECT_URL).hostname.split(".").slice(-2).join(".")}`;

export function isAllowedPersonalConnectAuthUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.origin === PORTAL_ORIGIN) return true;
  if (parsed.origin === ACCESS_ORIGIN) return true;
  return parsed.hostname.toLowerCase().endsWith(PORTAL_ZONE_SUFFIX);
}

export class DesktopPersonalConnect extends Context.Service<
  DesktopPersonalConnect,
  {
    readonly signIn: (
      input?: DesktopPersonalConnectSignInInput,
    ) => Effect.Effect<DesktopPersonalConnectSignInResult>;
    readonly provisionHost: (
      input: DesktopPersonalConnectProvisionInput,
    ) => Effect.Effect<DesktopPersonalConnectProvisionResult>;
  }
>()("@t3tools/desktop/cloud/DesktopPersonalConnect") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const windows = yield* ElectronWindow.ElectronWindow;
  const random = yield* SecureRandom.SecureRandom;

  const preloadPath = environment.path.join(environment.dirname, "personal-connect-preload.cjs");

  const createAuthWindow = (title: string, size: { width: number; height: number }) =>
    windows.create(
      {
        title,
        width: size.width,
        height: size.height,
        resizable: true,
        minimizable: false,
        maximizable: false,
        show: true,
        autoHideMenuBar: true,
        webPreferences: {
          partition: PERSONAL_CONNECT_PARTITION,
          preload: preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      { auxiliary: true },
    );

  const wireNavigationGuards = (authWindow: Electron.BrowserWindow) => {
    authWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    authWindow.webContents.on("will-navigate", (event, url) => {
      if (!isAllowedPersonalConnectAuthUrl(url)) {
        event.preventDefault();
      }
    });
  };

  const signIn: DesktopPersonalConnect["Service"]["signIn"] = Effect.fn(
    "desktop.personalConnect.signIn",
  )(function* (input): Effect.fn.Return<DesktopPersonalConnectSignInResult> {
    const windowResult = yield* createAuthWindow("登录 L3code Connect", {
      width: 480,
      height: 660,
    }).pipe(Effect.result);
    if (windowResult._tag === "Failure") {
      return {
        status: "error",
        message: windowResult.failure.message,
      };
    }

    const authWindow = windowResult.success;
    const senderId = authWindow.webContents.id;
    const state = yield* random.uuidV4();
    const existing = new Set(
      (input?.existingHostnames ?? []).map((host) => host.trim().toLowerCase()),
    );

    return yield* Effect.promise<DesktopPersonalConnectSignInResult>(
      () =>
        new Promise((resolve) => {
          let settled = false;
          let stage: "portal" | "pairing" = "portal";
          let pendingTargets: PersonalConnectDeviceEntry[] = [];
          let targetIndex = 0;
          const pairings: DesktopPersonalConnectPairingEntry[] = [];

          const finish = (result: DesktopPersonalConnectSignInResult) => {
            if (settled) return;
            settled = true;
            Electron.ipcMain.removeListener(PERSONAL_CONNECT_BRIDGE_CHANNEL, onBridgeMessage);
            if (!authWindow.isDestroyed()) {
              authWindow.close();
            }
            resolve(result);
          };

          const advanceNextHost = () => {
            if (targetIndex >= pendingTargets.length) {
              if (pairings.length === 0) {
                finish({
                  status: "error",
                  message:
                    "未能与任何已登记的电脑完成配对，请确认目标电脑在线且已开启 L3code Connect。",
                });
                return;
              }
              finish({ status: "ok", pairings });
              return;
            }
            const next = pendingTargets[targetIndex]!;
            if (!authWindow.isDestroyed()) {
              authWindow.setTitle(
                `正在配对 ${next.label} (${targetIndex + 1}/${pendingTargets.length})…`,
              );
              void authWindow
                .loadURL(`https://${next.hostname}${L3CODE_CONNECT_PAIR_PATH}?state=${state}`)
                .catch(() => {
                  targetIndex += 1;
                  advanceNextHost();
                });
            }
          };

          const onBridgeMessage = (event: Electron.IpcMainEvent, raw: unknown) => {
            if (event.sender.id !== senderId || typeof raw !== "string") return;
            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              return;
            }
            if (payload.state !== state) return;

            if (stage === "portal") {
              const devices = parsePersonalConnectDeviceList(
                payload.devices,
                typeof payload.hostname === "string" ? payload.hostname : null,
              );
              if (devices.length === 0) {
                finish({
                  status: "error",
                  message:
                    "当前账号下还没有已登记的电脑。请先在目标电脑的「设置 → 共享与访问」中开启 L3code Connect。",
                });
                return;
              }
              const newDevices = devices.filter(
                (device) => !existing.has(device.hostname.toLowerCase()),
              );
              pendingTargets = [...(newDevices.length > 0 ? newDevices : devices)];
              targetIndex = 0;
              stage = "pairing";
              advanceNextHost();
              return;
            }

            if (stage === "pairing") {
              const current = pendingTargets[targetIndex];
              if (
                current &&
                typeof payload.pairingUrl === "string" &&
                payload.pairingUrl.startsWith("https://")
              ) {
                pairings.push({
                  hostname: current.hostname,
                  label: current.label,
                  pairingUrl: payload.pairingUrl,
                });
              }
              targetIndex += 1;
              advanceNextHost();
            }
          };

          wireNavigationGuards(authWindow);
          Electron.ipcMain.on(PERSONAL_CONNECT_BRIDGE_CHANNEL, onBridgeMessage);
          authWindow.on("closed", () => finish({ status: "cancelled" }));
          void authWindow
            .loadURL(
              `${L3CODE_CONNECT_URL}${L3CODE_CONNECT_MOBILE_PATH}?state=${state}&client=desktop`,
            )
            .catch((error) => {
              finish({
                status: "error",
                message: error instanceof Error ? error.message : String(error),
              });
            });
        }),
    );
  });

  const provisionHost: DesktopPersonalConnect["Service"]["provisionHost"] = Effect.fn(
    "desktop.personalConnect.provisionHost",
  )(function* (input): Effect.fn.Return<DesktopPersonalConnectProvisionResult> {
    const windowResult = yield* createAuthWindow("一键接入 L3code Connect", {
      width: 500,
      height: 640,
    }).pipe(Effect.result);
    if (windowResult._tag === "Failure") {
      return {
        status: "error",
        message: windowResult.failure.message,
      };
    }

    const authWindow = windowResult.success;
    const senderId = authWindow.webContents.id;
    const state = yield* random.uuidV4();
    const defaultLabel = input.label?.trim() || "我的电脑";
    const defaultSlug = normalizePersonalConnectDeviceSlug(input.slug?.trim() || defaultLabel);

    return yield* Effect.promise<DesktopPersonalConnectProvisionResult>(
      () =>
        new Promise((resolve) => {
          let settled = false;
          const finish = (result: DesktopPersonalConnectProvisionResult) => {
            if (settled) return;
            settled = true;
            Electron.ipcMain.removeListener(PERSONAL_CONNECT_BRIDGE_CHANNEL, onBridgeMessage);
            if (!authWindow.isDestroyed()) {
              authWindow.close();
            }
            resolve(result);
          };

          const onBridgeMessage = (event: Electron.IpcMainEvent, raw: unknown) => {
            if (event.sender.id !== senderId || typeof raw !== "string") return;
            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              return;
            }
            if (payload.state !== state) return;

            if (payload.provision && typeof payload.provision === "object") {
              const config = payload.provision as PersonalConnectProvisionedHostConfig;
              finish({ status: "ok", config });
              return;
            }

            if (typeof payload.provisionError === "string") {
              finish({
                status: "error",
                code: payload.provisionError,
                message:
                  typeof payload.message === "string"
                    ? payload.message
                    : "自动配置 L3code Connect 失败，请检查 Worker 权限或改用手动配置。",
              });
            }
          };

          wireNavigationGuards(authWindow);
          Electron.ipcMain.on(PERSONAL_CONNECT_BRIDGE_CHANNEL, onBridgeMessage);
          authWindow.on("closed", () => finish({ status: "cancelled" }));
          const query = new URLSearchParams({
            state,
            label: defaultLabel,
            slug: defaultSlug,
            port: String(input.localPort),
          });
          void authWindow
            .loadURL(
              `${L3CODE_CONNECT_URL}${L3CODE_CONNECT_PROVISION_PAGE_PATH}?${query.toString()}`,
            )
            .catch((error) => {
              finish({
                status: "error",
                message: error instanceof Error ? error.message : String(error),
              });
            });
        }),
    );
  });

  return DesktopPersonalConnect.of({
    signIn,
    provisionHost,
  });
});

export const layer = Layer.effect(DesktopPersonalConnect, make);

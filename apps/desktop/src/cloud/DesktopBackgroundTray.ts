import type { DesktopBackgroundState } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

export class DesktopBackgroundTray extends Context.Service<
  DesktopBackgroundTray,
  {
    readonly sync: Effect.Effect<DesktopBackgroundState>;
    readonly getState: Effect.Effect<DesktopBackgroundState>;
    readonly setKeepRunningInBackground: (
      enabled: boolean,
    ) => Effect.Effect<DesktopBackgroundState>;
  }
>()("@t3tools/desktop/cloud/DesktopBackgroundTray") {}

const make = Effect.gen(function* () {
  const assets = yield* DesktopAssets.DesktopAssets;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const desktopState = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const runtimeContext = yield* Effect.context<
    | DesktopWindow.DesktopWindow
    | DesktopState.DesktopState
    | ElectronApp.ElectronApp
    | DesktopAppSettings.DesktopAppSettings
  >();
  const runFork = Effect.runForkWith(runtimeContext);

  let tray: Electron.Tray | null = null;
  let traySupported = true;

  const destroyTray = () => {
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
    }
    tray = null;
  };

  yield* Effect.addFinalizer(() => Effect.sync(destroyTray));

  const resolveTrayImage = Effect.gen(function* () {
    const iconPaths = yield* assets.iconPaths;
    const candidate =
      environment.platform === "win32"
        ? Option.orElse(iconPaths.ico, () => iconPaths.png)
        : Option.orElse(iconPaths.png, () => iconPaths.icns);
    if (Option.isNone(candidate)) return Electron.nativeImage.createEmpty();
    const raw = Electron.nativeImage.createFromPath(candidate.value);
    if (raw.isEmpty()) return raw;
    const size = environment.platform === "darwin" ? 18 : 22;
    const resized = raw.resize({ width: size, height: size });
    return resized;
  });

  const buildMenu = (): Electron.Menu =>
    Electron.Menu.buildFromTemplate([
      {
        label: m(msg("L3code 正在后台保持远程连接")),
        enabled: false,
      },
      { type: "separator" },
      {
        label: m(msg("打开 L3code")),
        click: () => {
          runFork(desktopWindow.activate.pipe(Effect.ignore));
        },
      },
      {
        label: m(msg("退出 L3code")),
        click: () => {
          runFork(Ref.set(desktopState.quitting, true).pipe(Effect.andThen(electronApp.quit)));
        },
      },
    ]);

  const sync: DesktopBackgroundTray["Service"]["sync"] = Effect.gen(function* () {
    const settings = yield* desktopSettings.get;
    if (!settings.keepRunningInBackground) {
      destroyTray();
      return {
        keepRunningInBackground: false,
        supported: traySupported,
        trayActive: false,
      };
    }

    if (!tray || tray.isDestroyed()) {
      const image = yield* resolveTrayImage;
      const created = yield* Effect.sync(() => {
        try {
          const instance = new Electron.Tray(image);
          instance.setToolTip("L3code");
          instance.setContextMenu(buildMenu());
          instance.on("click", () => {
            if (environment.platform === "darwin") {
              instance.popUpContextMenu(buildMenu());
            } else {
              runFork(desktopWindow.activate.pipe(Effect.ignore));
            }
          });
          return instance;
        } catch {
          traySupported = false;
          return null;
        }
      });
      tray = created;
    } else {
      tray.setContextMenu(buildMenu());
    }

    return {
      keepRunningInBackground: true,
      supported: traySupported,
      trayActive: tray !== null && !tray.isDestroyed(),
    };
  });

  const getState: DesktopBackgroundTray["Service"]["getState"] = sync;

  const setKeepRunningInBackground: DesktopBackgroundTray["Service"]["setKeepRunningInBackground"] =
    Effect.fn("desktop.backgroundTray.setKeepRunning")(function* (enabled) {
      yield* desktopSettings.setKeepRunningInBackground(enabled).pipe(Effect.ignore);
      return yield* sync;
    });

  return DesktopBackgroundTray.of({
    sync,
    getState,
    setKeepRunningInBackground,
  });
});

export const layer = Layer.effect(DesktopBackgroundTray, make);

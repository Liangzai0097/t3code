import type { DesktopBackgroundState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function DesktopKeepAliveSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const desktopBridge = window.desktopBridge;
  const getBackgroundState = desktopBridge?.getBackgroundState;
  const setKeepRunning = desktopBridge?.setKeepRunningInBackground;
  const [state, setState] = useState<DesktopBackgroundState | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial Electron background tray state from IPC
  useEffect(() => {
    if (!getBackgroundState) return;
    let active = true;
    void getBackgroundState().then((loaded) => {
      if (active) setState(loaded);
    });
    return () => {
      active = false;
    };
  }, [getBackgroundState]);

  if (!getBackgroundState || !setKeepRunning || !state) return null;

  const handleToggle = async (checked: boolean) => {
    setIsUpdating(true);
    const next = await setKeepRunning(checked).catch(() => null);
    if (next) setState(next);
    setIsUpdating(false);
  };

  return (
    <SettingsRow
      {...searchableSetting("desktop-keep-alive")}
      description={
        state.keepRunningInBackground
          ? gt(
              "Hide to the system tray instead of quitting when closing the window, so agents and remote access stay online.",
            )
          : gt(
              "Keep L3code running in the background and show a tray icon when closing the window.",
            )
      }
      control={
        <Switch
          checked={state.keepRunningInBackground}
          disabled={isUpdating}
          aria-label={gt("Keep running in background")}
          onCheckedChange={(checked) => void handleToggle(checked)}
        />
      }
    />
  );
}

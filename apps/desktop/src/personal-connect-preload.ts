import { contextBridge, ipcRenderer } from "electron";

export const PERSONAL_CONNECT_BRIDGE_CHANNEL = "desktop:personal-connect-bridge-message";

contextBridge.exposeInMainWorld("l3codeDesktopBridge", {
  postMessage: (message: string) => {
    if (typeof message === "string") {
      ipcRenderer.send(PERSONAL_CONNECT_BRIDGE_CHANNEL, message);
    }
  },
});

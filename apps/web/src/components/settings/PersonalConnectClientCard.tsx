import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  L3CODE_CONNECT_MOBILE_PATH,
  L3CODE_CONNECT_NAME,
  L3CODE_CONNECT_PAIR_PATH,
  L3CODE_CONNECT_URL,
} from "@t3tools/shared/appLinks";
import {
  parsePersonalConnectDeviceList,
  type PersonalConnectDeviceEntry,
} from "@t3tools/shared/personalConnectProtocol";
import { ExternalLinkIcon, LaptopIcon, LogInIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useState } from "react";

import { connectPairing as connectPairingAtom } from "~/connection/onboarding";
import { randomUUID } from "~/lib/utils";
import { type EnvironmentPresentation } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { parsePairingUrlFields } from "./ConnectionsSettings.logic";

const PORTAL_ORIGIN = new URL(L3CODE_CONNECT_URL).origin;

export function PersonalConnectClientCard({
  savedEnvironments,
  onDone,
  onError,
}: {
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly onDone: () => void;
  readonly onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const desktopBridge = window.desktopBridge;
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const [signingIn, setSigningIn] = useState(false);
  const [popupState, setPopupState] = useState<string | null>(null);
  const [webDevices, setWebDevices] = useState<ReadonlyArray<PersonalConnectDeviceEntry>>([]);

  const existingHostnames = (() => {
    const hosts = new Set<string>();
    for (const environment of savedEnvironments) {
      const displayUrl = environment.displayUrl;
      if (!displayUrl) continue;
      const parsed = URL.parse(displayUrl.includes("://") ? displayUrl : `https://${displayUrl}`);
      if (parsed) {
        hosts.add(parsed.hostname.toLowerCase());
      }
    }
    return [...hosts];
  })();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external browser popup postMessage during L3code Connect discovery
  useEffect(() => {
    if (!popupState) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== PORTAL_ORIGIN) return;
      let payload: unknown = event.data;
      if (typeof payload === "string") {
        const trimmed = payload.trim();
        if (!trimmed.startsWith("{")) return;
        payload = JSON.parse(trimmed);
      }
      if (!payload || typeof payload !== "object") return;
      if (!("state" in payload) || payload.state !== popupState) return;
      const rawHostname =
        "hostname" in payload && typeof payload.hostname === "string" ? payload.hostname : null;
      const rawDevices = "devices" in payload ? payload.devices : undefined;
      const devices = parsePersonalConnectDeviceList(rawDevices, rawHostname);
      setWebDevices(devices);
      setPopupState(null);
      setSigningIn(false);
      if (devices.length === 0) {
        onError(
          gt(
            "No registered computers found under this account yet. Enable L3code Connect on your computer first.",
          ),
        );
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [gt, onError, popupState]);

  const handleDesktopSignIn = async () => {
    if (!desktopBridge?.personalConnectSignIn) return;
    setSigningIn(true);
    onError(null);
    const result = await desktopBridge.personalConnectSignIn({ existingHostnames });
    if (result.status === "cancelled") {
      setSigningIn(false);
      return;
    }
    if (result.status === "error") {
      onError(result.message);
      setSigningIn(false);
      return;
    }

    let connectedCount = 0;
    let lastError: string | null = null;
    for (const pairing of result.pairings) {
      const parsed = parsePairingUrlFields(pairing.pairingUrl);
      if (!parsed) continue;
      const outcome = await connectPairing({
        host: parsed.host,
        pairingCode: parsed.pairingCode,
      });
      if (outcome._tag === "Success") {
        connectedCount += 1;
      } else if (!isAtomCommandInterrupted(outcome)) {
        const failure = squashAtomCommandFailure(outcome);
        lastError =
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Failed to connect to {label}.", { label: pairing.label });
      }
    }

    setSigningIn(false);
    if (connectedCount > 0) {
      toastManager.add({
        type: "success",
        title: gt("Connected {count} computer(s)", { count: connectedCount }),
        description: gt("Your computers are now synced and ready."),
      });
      onDone();
      return;
    }
    onError(lastError ?? gt("Could not pair with your computers."));
  };

  const handleWebSignIn = () => {
    const state = randomUUID();
    setPopupState(state);
    setWebDevices([]);
    setSigningIn(true);
    onError(null);
    const query = new URLSearchParams({
      state,
      client: "web",
      returnOrigin: window.location.origin,
    });
    const url = `${L3CODE_CONNECT_URL}${L3CODE_CONNECT_MOBILE_PATH}?${query.toString()}`;
    const popup = window.open(url, "l3code-personal-connect", "width=500,height=680");
    if (!popup) {
      setSigningIn(false);
      setPopupState(null);
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            <T>
              Sign in with <Var>{L3CODE_CONNECT_NAME}</Var>
            </T>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>Sign in once to discover and connect all computers registered under your account.</T>
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={signingIn}
          onClick={
            desktopBridge?.personalConnectSignIn
              ? () => void handleDesktopSignIn()
              : handleWebSignIn
          }
        >
          {signingIn ? <Spinner size="sm" /> : <LogInIcon className="size-3.5" />}
          {signingIn
            ? gt("Signing in…")
            : gt("Sign in to {product}", { product: L3CODE_CONNECT_NAME })}
        </Button>
      </div>

      {webDevices.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 pt-2.5">
          <div className="text-xs font-medium text-muted-foreground">
            <T>Registered computers:</T>
          </div>
          <div className="grid gap-1.5">
            {webDevices.map((device) => (
              <div
                key={device.hostname}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2.5 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <LaptopIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{device.label}</div>
                    <div className="truncate font-mono text-2xs text-muted-foreground">
                      {device.hostname}
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  render={
                    <a
                      href={`https://${device.hostname}${L3CODE_CONNECT_PAIR_PATH}`}
                      target="_blank"
                      rel="noreferrer"
                    />
                  }
                >
                  <T>Pair</T>
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-end">
        <a
          className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
          href={L3CODE_CONNECT_URL}
          target="_blank"
          rel="noreferrer"
        >
          <T>Manage registered devices</T>
          <ExternalLinkIcon className="size-3" />
        </a>
      </div>
    </div>
  );
}

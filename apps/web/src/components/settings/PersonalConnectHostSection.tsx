import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type PersonalConnectStatus } from "@t3tools/contracts";
import {
  L3CODE_CONNECT_ACCESS_URL,
  L3CODE_CONNECT_NAME,
  L3CODE_CONNECT_URL,
} from "@t3tools/shared/appLinks";
import { CloudIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsSection } from "./settingsLayout";

function statusBadgeProps(
  status: PersonalConnectStatus | null,
  gt: ReturnType<typeof useGT>,
): {
  readonly variant: "success" | "info" | "warning" | "error" | "secondary";
  readonly label: string;
} {
  if (!status || !status.enabled) {
    return {
      variant: "secondary",
      label: status?.configSource === "persisted" ? gt("Paused") : gt("Not configured"),
    };
  }
  switch (status.tunnelRuntimeStatus) {
    case "running":
      return {
        variant: "success",
        label: status.tunnelProtocol
          ? gt("Online ({protocol})", { protocol: status.tunnelProtocol.toUpperCase() })
          : gt("Online"),
      };
    case "connecting":
    case "not-installed":
      return { variant: "info", label: gt("Starting tunnel…") };
    case "spawn-failed":
    case "unsupported-platform":
      return { variant: "error", label: gt("Tunnel error") };
    case "disabled":
      return {
        variant: status.configSource === "env" ? "info" : "warning",
        label: gt("Access verified"),
      };
  }
}

export function PersonalConnectHostSection({
  environmentId,
  environmentLabel,
  canEdit,
  isLocalPrimary,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canEdit: boolean;
  readonly isLocalPrimary: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const desktopBridge = window.desktopBridge;
  const query = useEnvironmentQuery(
    serverEnvironment.l3codeConnectStatus({ environmentId, input: {} }),
    m,
  );
  const configureCommand = useAtomCommand(serverEnvironment.configureL3codeConnect, {
    reportFailure: false,
  });
  const disableCommand = useAtomCommand(serverEnvironment.disableL3codeConnect, {
    reportFailure: false,
  });

  const status = query.data;
  const [labelInput, setLabelInput] = useState("");
  const [publicOriginInput, setPublicOriginInput] = useState("");
  const [issuerInput, setIssuerInput] = useState(L3CODE_CONNECT_ACCESS_URL);
  const [audienceInput, setAudienceInput] = useState("");
  const [ownerEmailInput, setOwnerEmailInput] = useState("");
  const [tunnelTokenInput, setTunnelTokenInput] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [missingTokenHint, setMissingTokenHint] = useState(false);

  const badge = statusBadgeProps(status, gt);
  const effectiveLabel = labelInput.trim() || status?.label || environmentLabel;

  const resolveLocalPort = (): number => {
    if (status?.localPort && status.localPort > 0) return status.localPort;
    const bootstrapUrl = desktopBridge?.getLocalEnvironmentBootstraps?.()[0]?.httpBaseUrl;
    if (bootstrapUrl) {
      const parsed = URL.parse(bootstrapUrl);
      const port = parsed ? Number(parsed.port) : NaN;
      if (Number.isInteger(port) && port > 0) return port;
    }
    const currentPort = Number(window.location.port);
    return Number.isInteger(currentPort) && currentPort > 0 ? currentPort : 3773;
  };

  const handleOneClickProvision = async () => {
    if (!desktopBridge?.personalConnectProvisionHost || !canEdit) return;
    setBusy(true);
    setActionError(null);
    setMissingTokenHint(false);
    const localPort = resolveLocalPort();
    const provisionResult = await desktopBridge.personalConnectProvisionHost({
      label: effectiveLabel,
      localPort,
    });

    if (provisionResult.status === "cancelled") {
      setBusy(false);
      return;
    }

    if (provisionResult.status === "error") {
      if (provisionResult.code === "cloudflare_token_missing") {
        setMissingTokenHint(true);
        setManualOpen(true);
      }
      setActionError(provisionResult.message);
      setBusy(false);
      return;
    }

    const config = provisionResult.config;
    const saved = await configureCommand({
      environmentId,
      input: {
        enabled: true,
        label: config.label,
        hostname: config.hostname,
        publicOrigin: config.publicOrigin,
        issuer: config.issuer,
        hostAccessAudience: config.hostAccessAudience,
        ownerEmail: config.ownerEmail,
        tunnelId: config.tunnelId,
        tunnelName: config.tunnelName,
        ...(config.tunnelToken ? { tunnelToken: config.tunnelToken } : {}),
        ...(config.tunnelCredentialsJson
          ? { tunnelCredentialsJson: config.tunnelCredentialsJson }
          : {}),
      },
    });
    setBusy(false);
    if (saved._tag === "Failure") {
      if (!isAtomCommandInterrupted(saved)) {
        const failure = squashAtomCommandFailure(saved);
        setActionError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Failed to apply L3code Connect configuration."),
        );
      }
      return;
    }
    await query.refresh();
    toastManager.add({
      type: "success",
      title: gt("{product} is active", { product: L3CODE_CONNECT_NAME }),
      description: gt("Clients can now sign in and sync with {hostname}.", {
        hostname: config.hostname,
      }),
    });
  };

  const handleSaveManual = async () => {
    const publicOrigin = (publicOriginInput.trim() || status?.publicOrigin || "").trim();
    const issuer = (issuerInput.trim() || status?.issuer || L3CODE_CONNECT_ACCESS_URL).trim();
    const ownerEmail = (ownerEmailInput.trim() || status?.ownerEmail || "").trim();
    const audience = audienceInput.trim();
    if (!publicOrigin || !issuer || !ownerEmail) {
      setActionError(gt("Public origin, Access issuer, and owner email are required."));
      return;
    }
    setBusy(true);
    setActionError(null);
    const saved = await configureCommand({
      environmentId,
      input: {
        enabled: true,
        label: effectiveLabel,
        publicOrigin,
        issuer,
        ...(audience ? { hostAccessAudience: audience } : {}),
        ownerEmail,
        ...(tunnelTokenInput.trim() ? { tunnelToken: tunnelTokenInput.trim() } : {}),
      },
    });
    setBusy(false);
    if (saved._tag === "Failure") {
      if (!isAtomCommandInterrupted(saved)) {
        const failure = squashAtomCommandFailure(saved);
        setActionError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Failed to save configuration."),
        );
      }
      return;
    }
    setTunnelTokenInput("");
    await query.refresh();
    toastManager.add({
      type: "success",
      title: gt("Configuration saved"),
      description: gt("{product} settings were applied immediately.", {
        product: L3CODE_CONNECT_NAME,
      }),
    });
  };

  const handleDisable = async (clearConfig: boolean) => {
    setBusy(true);
    setActionError(null);
    const outcome = await disableCommand({
      environmentId,
      input: { clearConfig },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      if (!isAtomCommandInterrupted(outcome)) {
        const failure = squashAtomCommandFailure(outcome);
        setActionError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Failed to update configuration."),
        );
      }
      return;
    }
    await query.refresh();
  };

  const handleCopyOrigin = () => {
    if (!status?.publicOrigin) return;
    void navigator.clipboard?.writeText(status.publicOrigin);
    toastManager.add({
      type: "info",
      title: gt("Copied URL"),
      description: status.publicOrigin,
    });
  };

  return (
    <SettingsSection
      id="l3code-connect-host"
      title={L3CODE_CONNECT_NAME}
      icon={<CloudIcon aria-hidden className="size-4" />}
      headerAction={<Badge variant={badge.variant}>{badge.label}</Badge>}
    >
      <div className="space-y-3 p-3.5 sm:p-4">
        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>
            Expose this machine over your personal Cloudflare domain with Access SSO so your other
            computers and mobile devices can discover and connect automatically after signing in.
          </T>
        </p>

        {status?.enabled && status.publicOrigin ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium text-foreground">
                {status.label ?? status.hostname ?? environmentLabel}
              </div>
              <div className="truncate font-mono text-muted-foreground">{status.publicOrigin}</div>
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="ghost" onClick={handleCopyOrigin}>
                <CopyIcon className="size-3.5" />
                <T>Copy</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canEdit || busy}
                onClick={() => void handleDisable(false)}
              >
                <T>Pause</T>
              </Button>
              {status.configSource === "persisted" ? (
                <Button
                  type="button"
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canEdit || busy}
                  onClick={() => void handleDisable(true)}
                >
                  <T>Reset</T>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {status?.tunnelFailureReason && status.enabled ? (
          <Alert variant="warning">
            <AlertDescription>{status.tunnelFailureReason}</AlertDescription>
          </Alert>
        ) : null}

        {actionError ? (
          <Alert variant="error">
            <AlertDescription>{actionError}</AlertDescription>
          </Alert>
        ) : null}

        {missingTokenHint ? (
          <Alert variant="info">
            <AlertDescription>
              <div className="space-y-1">
                <div>
                  <T>
                    Automatic tunnel creation requires a Cloudflare API Token in Worker secrets
                    (with Cloudflare Tunnel Edit, Access Apps Edit, and DNS Edit permissions):
                  </T>
                </div>
                <code className="block rounded bg-background px-2 py-1 font-mono text-2xs">
                  wrangler secret put CLOUDFLARE_API_TOKEN --config wrangler.local.jsonc
                </code>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {isLocalPrimary && desktopBridge?.personalConnectProvisionHost ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              className="flex-1"
              value={labelInput}
              placeholder={status?.label ?? environmentLabel}
              aria-label={gt("Computer display name")}
              disabled={!canEdit || busy}
              onChange={(event) => setLabelInput(event.target.value)}
            />
            <Button
              type="button"
              disabled={!canEdit || busy}
              onClick={() => void handleOneClickProvision()}
            >
              {busy ? <Spinner size="sm" /> : null}
              {status?.enabled
                ? gt("Update connection")
                : gt("Set up {product}", { product: L3CODE_CONNECT_NAME })}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setManualOpen((prev) => !prev)}
          >
            {manualOpen ? gt("Hide manual settings") : gt("Manual / tunnel token settings")}
          </Button>
          <a
            className="inline-flex items-center gap-1 text-muted-foreground underline underline-offset-4 hover:text-foreground"
            href={L3CODE_CONNECT_URL}
            target="_blank"
            rel="noreferrer"
          >
            <T>
              Open <Var>{L3CODE_CONNECT_NAME}</Var> portal
            </T>
            <ExternalLinkIcon className="size-3" />
          </a>
        </div>

        {manualOpen ? (
          <div className="space-y-2.5 border-t border-border/60 pt-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={publicOriginInput}
                placeholder={status?.publicOrigin ?? "https://mac.l1angzai.xyz"}
                aria-label={gt("Public origin")}
                disabled={!canEdit || busy}
                onChange={(event) => setPublicOriginInput(event.target.value)}
              />
              <Input
                value={issuerInput}
                placeholder={status?.issuer ?? L3CODE_CONNECT_ACCESS_URL}
                aria-label={gt("Access issuer")}
                disabled={!canEdit || busy}
                onChange={(event) => setIssuerInput(event.target.value)}
              />
              <Input
                value={audienceInput}
                placeholder={
                  status?.hasHostAccessAudience
                    ? gt("Host Access AUD (saved)")
                    : gt("Host Access AUD")
                }
                aria-label={gt("Host Access AUD")}
                disabled={!canEdit || busy}
                onChange={(event) => setAudienceInput(event.target.value)}
              />
              <Input
                value={ownerEmailInput}
                placeholder={status?.ownerEmail ?? gt("Owner email")}
                aria-label={gt("Owner email")}
                disabled={!canEdit || busy}
                onChange={(event) => setOwnerEmailInput(event.target.value)}
              />
            </div>
            <Input
              type="password"
              value={tunnelTokenInput}
              placeholder={
                status?.hasTunnelAuth
                  ? gt("Tunnel token (configured; paste new token to replace)")
                  : gt("Optional Cloudflare Tunnel token (to manage cloudflared here)")
              }
              aria-label={gt("Cloudflare Tunnel token")}
              disabled={!canEdit || busy}
              onChange={(event) => setTunnelTokenInput(event.target.value)}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canEdit || busy}
                onClick={() => void handleSaveManual()}
              >
                {busy ? <Spinner size="sm" /> : null}
                <T>Save settings</T>
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

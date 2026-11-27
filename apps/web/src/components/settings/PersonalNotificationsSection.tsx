import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PersonalNotificationDeliveryOutcome } from "@t3tools/contracts";
import { BellRingIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

export function PersonalNotificationsSection() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  if (!primaryEnvironmentId) return null;
  return <PersonalNotificationsInner environmentId={primaryEnvironmentId} />;
}

function PersonalNotificationsInner({
  environmentId,
}: {
  readonly environmentId: ReturnType<typeof usePrimaryEnvironmentId> & string;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.personalNotificationSettings({ environmentId, input: {} }),
    m,
  );
  const updateCommand = useAtomCommand(serverEnvironment.updatePersonalNotifications, {
    reportFailure: false,
  });
  const testCommand = useAtomCommand(serverEnvironment.sendPersonalNotificationTest, {
    reportFailure: false,
  });

  const config = query.data;
  const [barkInput, setBarkInput] = useState("");
  const [ntfyInput, setNtfyInput] = useState("");
  const [webhookInput, setWebhookInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResults, setTestResults] =
    useState<ReadonlyArray<PersonalNotificationDeliveryOutcome> | null>(null);

  if (!config) return null;

  const applyFlagPatch = async (patch: {
    readonly enabled?: boolean;
    readonly notifyOnCompleted?: boolean;
    readonly notifyOnWaitingForInput?: boolean;
    readonly notifyOnFailed?: boolean;
  }) => {
    setError(null);
    const result = await updateCommand({ environmentId, input: patch });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, m) ?? failure.message)
          : gt("Failed to update push notification settings."),
      );
      return;
    }
    await query.refresh();
  };

  const handleSaveUrls = async () => {
    setSaving(true);
    setError(null);
    const result = await updateCommand({
      environmentId,
      input: {
        enabled: true,
        ...(barkInput.trim() ? { barkUrl: barkInput.trim() } : {}),
        ...(ntfyInput.trim() ? { ntfyTopicUrl: ntfyInput.trim() } : {}),
        ...(webhookInput.trim() ? { webhookUrl: webhookInput.trim() } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Failed to save push notification channels."),
        );
      }
      return;
    }
    setBarkInput("");
    setNtfyInput("");
    setWebhookInput("");
    await query.refresh();
    toastManager.add({
      type: "success",
      title: gt("Push channels saved"),
      description: gt("Remote notifications are ready for Bark, ntfy, and webhooks."),
    });
  };

  const handleClearChannel = async (channel: "barkUrl" | "ntfyTopicUrl" | "webhookUrl") => {
    setSaving(true);
    setError(null);
    await updateCommand({
      environmentId,
      input: { [channel]: "" },
    });
    setSaving(false);
    await query.refresh();
  };

  const handleSendTest = async () => {
    setTesting(true);
    setError(null);
    setTestResults(null);
    const result = await testCommand({ environmentId, input: {} });
    setTesting(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Failed to send test notification."),
        );
      }
      return;
    }
    setTestResults(result.value.deliveries);
  };

  return (
    <>
      <SettingsRow
        title={gt("Mobile & remote push notifications")}
        description={gt(
          "Send lightweight push alerts to Bark (iOS), ntfy, or a webhook when tasks finish, fail, or wait for approval while you're away.",
        )}
        control={
          <Switch
            checked={config.enabled}
            aria-label={gt("Enable remote push notifications")}
            onCheckedChange={(checked) => void applyFlagPatch({ enabled: checked })}
          />
        }
      />
      <div className="space-y-3 border-t border-border/50 px-3 py-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <label className="flex items-center gap-2">
            <Switch
              checked={config.notifyOnCompleted}
              aria-label={gt("Notify when completed")}
              onCheckedChange={(checked) => void applyFlagPatch({ notifyOnCompleted: checked })}
            />
            <T>Completed</T>
          </label>
          <label className="flex items-center gap-2">
            <Switch
              checked={config.notifyOnWaitingForInput}
              aria-label={gt("Notify when approval or input is needed")}
              onCheckedChange={(checked) =>
                void applyFlagPatch({ notifyOnWaitingForInput: checked })
              }
            />
            <T>Approval / input needed</T>
          </label>
          <label className="flex items-center gap-2">
            <Switch
              checked={config.notifyOnFailed}
              aria-label={gt("Notify when failed")}
              onCheckedChange={(checked) => void applyFlagPatch({ notifyOnFailed: checked })}
            />
            <T>Failed</T>
          </label>
        </div>

        <div className="grid gap-2">
          <div className="flex items-center gap-2">
            <Input
              className="flex-1"
              type="password"
              value={barkInput}
              aria-label={gt("Bark push URL")}
              placeholder={
                config.barkUrlPreview
                  ? gt("Bark: {preview} (paste new URL to replace)", {
                      preview: config.barkUrlPreview,
                    })
                  : gt("Bark URL (https://api.day.app/YOUR_KEY)")
              }
              onChange={(event) => setBarkInput(event.target.value)}
            />
            {config.barkConfigured ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => void handleClearChannel("barkUrl")}
              >
                <T>Clear</T>
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Input
              className="flex-1"
              type="password"
              value={ntfyInput}
              aria-label={gt("ntfy topic URL")}
              placeholder={
                config.ntfyUrlPreview
                  ? gt("ntfy: {preview} (paste new URL to replace)", {
                      preview: config.ntfyUrlPreview,
                    })
                  : gt("ntfy Topic URL (https://ntfy.sh/YOUR_TOPIC)")
              }
              onChange={(event) => setNtfyInput(event.target.value)}
            />
            {config.ntfyConfigured ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => void handleClearChannel("ntfyTopicUrl")}
              >
                <T>Clear</T>
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Input
              className="flex-1"
              type="password"
              value={webhookInput}
              aria-label={gt("Custom Webhook URL")}
              placeholder={
                config.webhookUrlPreview
                  ? gt("Webhook: {preview} (paste new URL to replace)", {
                      preview: config.webhookUrlPreview,
                    })
                  : gt("Webhook URL (https://...)")
              }
              onChange={(event) => setWebhookInput(event.target.value)}
            />
            {config.webhookConfigured ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => void handleClearChannel("webhookUrl")}
              >
                <T>Clear</T>
              </Button>
            ) : null}
          </div>
        </div>

        {error ? (
          <Alert variant="error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {testResults ? (
          <div className="flex flex-wrap gap-1.5">
            {testResults.map((item) => (
              <Badge key={item.channel} variant={item.ok ? "success" : "error"}>
                {item.channel}: {item.ok ? gt("Sent") : (item.error ?? gt("Failed"))}
              </Badge>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={testing || saving}
            onClick={() => void handleSendTest()}
          >
            {testing ? <Spinner size="sm" /> : <BellRingIcon className="size-3.5" />}
            <T>Send test push</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || (!barkInput.trim() && !ntfyInput.trim() && !webhookInput.trim())}
            onClick={() => void handleSaveUrls()}
          >
            {saving ? <Spinner size="sm" /> : null}
            <T>Save push channels</T>
          </Button>
        </div>
      </div>
    </>
  );
}

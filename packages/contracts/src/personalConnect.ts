import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const PersonalConnectConfigSource = Schema.Literals(["unconfigured", "env", "persisted"]);
export type PersonalConnectConfigSource = typeof PersonalConnectConfigSource.Type;

export const PersonalConnectTunnelMode = Schema.Literals(["none", "token", "credentials"]);
export type PersonalConnectTunnelMode = typeof PersonalConnectTunnelMode.Type;

export const PersonalConnectTunnelRuntimeStatus = Schema.Literals([
  "disabled",
  "connecting",
  "running",
  "not-installed",
  "unsupported-platform",
  "spawn-failed",
]);
export type PersonalConnectTunnelRuntimeStatus = typeof PersonalConnectTunnelRuntimeStatus.Type;

export const PersonalConnectStatus = Schema.Struct({
  configSource: PersonalConnectConfigSource,
  enabled: Schema.Boolean,
  label: Schema.NullOr(Schema.String),
  hostname: Schema.NullOr(Schema.String),
  publicOrigin: Schema.NullOr(Schema.String),
  issuer: Schema.NullOr(Schema.String),
  ownerEmail: Schema.NullOr(Schema.String),
  hasHostAccessAudience: Schema.Boolean,
  tunnelMode: PersonalConnectTunnelMode,
  hasTunnelAuth: Schema.Boolean,
  tunnelId: Schema.NullOr(Schema.String),
  tunnelName: Schema.NullOr(Schema.String),
  localPort: Schema.NullOr(Schema.Int),
  tunnelRuntimeStatus: PersonalConnectTunnelRuntimeStatus,
  tunnelProtocol: Schema.NullOr(Schema.String),
  tunnelFailureReason: Schema.NullOr(Schema.String),
  relayClientAvailable: Schema.Boolean,
  relayClientVersion: Schema.NullOr(Schema.String),
});
export type PersonalConnectStatus = typeof PersonalConnectStatus.Type;

export const PersonalConnectConfigureInput = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  label: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  hostname: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  publicOrigin: TrimmedNonEmptyString,
  issuer: TrimmedNonEmptyString,
  hostAccessAudience: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  ownerEmail: TrimmedNonEmptyString,
  tunnelToken: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  tunnelCredentialsJson: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  tunnelId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  tunnelName: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  clearTunnelAuth: Schema.optionalKey(Schema.Boolean),
});
export type PersonalConnectConfigureInput = typeof PersonalConnectConfigureInput.Type;

export const PersonalConnectDisableInput = Schema.Struct({
  clearConfig: Schema.optionalKey(Schema.Boolean),
});
export type PersonalConnectDisableInput = typeof PersonalConnectDisableInput.Type;

export class PersonalConnectConfigurationError extends Schema.TaggedError<PersonalConnectConfigurationError>()(
  "PersonalConnectConfigurationError",
  {
    message: Schema.String,
  },
) {}

export const PersonalNotificationChannel = Schema.Literals(["bark", "ntfy", "webhook"]);
export type PersonalNotificationChannel = typeof PersonalNotificationChannel.Type;

export const PersonalNotificationSettings = Schema.Struct({
  enabled: Schema.Boolean,
  notifyOnCompleted: Schema.Boolean,
  notifyOnWaitingForInput: Schema.Boolean,
  notifyOnFailed: Schema.Boolean,
  barkConfigured: Schema.Boolean,
  barkUrlPreview: Schema.NullOr(Schema.String),
  ntfyConfigured: Schema.Boolean,
  ntfyUrlPreview: Schema.NullOr(Schema.String),
  webhookConfigured: Schema.Boolean,
  webhookUrlPreview: Schema.NullOr(Schema.String),
});
export type PersonalNotificationSettings = typeof PersonalNotificationSettings.Type;

export const PersonalNotificationUpdateInput = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  notifyOnCompleted: Schema.optionalKey(Schema.Boolean),
  notifyOnWaitingForInput: Schema.optionalKey(Schema.Boolean),
  notifyOnFailed: Schema.optionalKey(Schema.Boolean),
  /** Undefined keeps existing secret; empty string or null clears it; URL replaces it. */
  barkUrl: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  ntfyTopicUrl: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  webhookUrl: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type PersonalNotificationUpdateInput = typeof PersonalNotificationUpdateInput.Type;

export const PersonalNotificationDeliveryOutcome = Schema.Struct({
  channel: PersonalNotificationChannel,
  ok: Schema.Boolean,
  statusCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
});
export type PersonalNotificationDeliveryOutcome = typeof PersonalNotificationDeliveryOutcome.Type;

export const PersonalNotificationTestResult = Schema.Struct({
  deliveries: Schema.Array(PersonalNotificationDeliveryOutcome),
});
export type PersonalNotificationTestResult = typeof PersonalNotificationTestResult.Type;

export class PersonalNotificationConfigurationError extends Schema.TaggedError<PersonalNotificationConfigurationError>()(
  "PersonalNotificationConfigurationError",
  {
    message: Schema.String,
  },
) {}

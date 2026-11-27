import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { useGT, useLocale, useMessages } from "gt-react";

import { formatContextWindowTokens } from "~/lib/contextWindow";
import { cn } from "~/lib/utils";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

export type UsageTone = "error" | "warning" | null;

export interface ContextWindowDisplay {
  readonly maxTokens: number | null;
  readonly rawUsedPercentage: number | null;
  readonly used: number | null;
  readonly tone: UsageTone;
  readonly threshold: number | null;
  readonly tick: number | null;
  readonly usedTokens: string;
  readonly summaryValue: string;
}

export function deriveContextWindowDisplay(usage: ContextWindowSnapshot): ContextWindowDisplay {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const rawUsedPercentage =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.max(0, Math.min(100, usage.usedPercentage))
      : null;
  const used = rawUsedPercentage !== null ? Math.round(rawUsedPercentage) : null;
  const tone: UsageTone =
    used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const usedTokens = formatContextWindowTokens(usage.usedTokens);
  const summaryValue =
    maxTokens !== null ? `${usedTokens} / ${formatContextWindowTokens(maxTokens)}` : usedTokens;
  return {
    maxTokens,
    rawUsedPercentage,
    used,
    tone,
    threshold,
    tick,
    usedTokens,
    summaryValue,
  };
}

export function UsageProgressTrack({
  fill,
  tone,
  tick = null,
  muted = false,
  className,
}: {
  readonly fill: number;
  readonly tone: UsageTone;
  readonly tick?: number | null;
  readonly muted?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "relative block h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20",
        className,
      )}
    >
      {fill > 0 ? (
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            tone === "error"
              ? "bg-error"
              : tone === "warning"
                ? "bg-warning"
                : muted
                  ? "bg-muted-foreground"
                  : "bg-foreground/80",
          )}
          style={{ width: `max(${fill}%, 6px)` }}
        />
      ) : null}
      {tick !== null ? (
        <span
          aria-hidden
          className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/75"
          style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
        />
      ) : null}
    </span>
  );
}

export function ContextWindowDetailsLines({
  usage,
  display,
  showHeadline = true,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly display: ContextWindowDisplay;
  readonly showHeadline?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();

  return (
    <>
      {showHeadline ? (
        <span className="text-foreground">
          {display.used !== null
            ? gt("Context: {used}% used", { used: display.used })
            : gt("Context: {usedTokens} tokens used", { usedTokens: display.usedTokens })}
        </span>
      ) : null}
      {display.maxTokens !== null ? (
        <span className="text-muted-foreground">
          {gt("{used} of {max} tokens", {
            used: usage.usedTokens.toLocaleString(locale),
            max: display.maxTokens.toLocaleString(locale),
          })}
        </span>
      ) : !showHeadline ? (
        <span className="text-muted-foreground">
          {gt("{usedTokens} tokens used", { usedTokens: display.usedTokens })}
        </span>
      ) : null}
      {display.threshold !== null && display.threshold > 0 ? (
        <span className="text-muted-foreground">
          {formatContextWindowCompactionMessage(display.threshold, m)}
        </span>
      ) : null}
    </>
  );
}

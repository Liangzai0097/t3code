import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { useGT } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import {
  ContextWindowDetailsLines,
  deriveContextWindowDisplay,
  UsageProgressTrack,
  type UsageTone,
} from "./contextWindowPresentation";
import { useComposerMenuState } from "./useComposerMenuState";

const CONTEXT_RING_RADIUS = 6.5;
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS;

function ContextWindowRing({
  rawUsedPercentage,
  tone,
  size,
}: {
  readonly rawUsedPercentage: number | null;
  readonly tone: UsageTone;
  readonly size: ComposerControlSize;
}) {
  const fillRatio =
    rawUsedPercentage === null
      ? 0
      : rawUsedPercentage > 0
        ? Math.max(0.03, Math.min(1, rawUsedPercentage / 100))
        : 0;
  const strokeOffset = CONTEXT_RING_CIRCUMFERENCE * (1 - fillRatio);

  return (
    <svg
      aria-hidden="true"
      data-composer-control-icon
      viewBox="0 0 18 18"
      className={cn("-rotate-90", size === "xs" ? "size-4 sm:size-3.5" : "size-4")}
    >
      <circle
        cx="9"
        cy="9"
        r={CONTEXT_RING_RADIUS}
        fill="none"
        strokeWidth="2"
        strokeDasharray={rawUsedPercentage === null ? "2.5 2.5" : undefined}
        className="stroke-muted-foreground/30 dark:stroke-muted-foreground/20"
      />
      {fillRatio > 0 ? (
        <circle
          cx="9"
          cy="9"
          r={CONTEXT_RING_RADIUS}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={CONTEXT_RING_CIRCUMFERENCE}
          strokeDashoffset={strokeOffset}
          className={cn(
            "transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none",
            tone === "error"
              ? "stroke-error"
              : tone === "warning"
                ? "stroke-warning"
                : "stroke-foreground/75",
          )}
        />
      ) : null}
    </svg>
  );
}

/** Circular context window indicator next to the composer model selector. */
export const ComposerContextIndicator = memo(function ComposerContextIndicator({
  usage,
  size = "sm",
  hidden = false,
  popupAlign = "center",
}: {
  readonly usage: ContextWindowSnapshot;
  readonly size?: ComposerControlSize;
  readonly hidden?: boolean;
  readonly popupAlign?: "start" | "center" | "end";
}) {
  const gt = useGT();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(hidden);
  const display = deriveContextWindowDisplay(usage);
  const label = gt("Context", { $context: "context window row label" });
  const ariaValue =
    display.used !== null
      ? gt("{used}% used", { used: display.used })
      : gt("{usedTokens} tokens used", { usedTokens: display.usedTokens });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  size={size}
                  data-composer-context-indicator="true"
                  className={cn(
                    "px-0 data-popup-open:bg-accent data-popup-open:text-foreground",
                    size === "xs" ? "w-7 sm:w-6" : "w-7",
                  )}
                  aria-label={gt("{label}: {value}", { label, value: ariaValue })}
                />
              }
            />
          }
        >
          <ContextWindowRing
            rawUsedPercentage={display.rawUsedPercentage}
            tone={display.tone}
            size={size}
          />
        </TooltipTrigger>
        <TooltipPopup side="top">
          <div className="flex flex-col gap-0.5">
            <ContextWindowDetailsLines usage={usage} display={display} />
          </div>
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="top"
        align={popupAlign}
        padding="compact"
        className="w-64"
        {...composerFloatingLayerProps}
      >
        <div className="flex flex-col gap-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium text-foreground">{label}</span>
            <span
              className={cn(
                "font-medium tabular-nums",
                display.tone === "error"
                  ? "text-error-foreground"
                  : display.tone === "warning"
                    ? "text-warning-foreground"
                    : "text-foreground/80",
              )}
            >
              {display.used !== null ? `${display.used}%` : display.summaryValue}
            </span>
          </div>
          {display.used !== null ? (
            <UsageProgressTrack fill={display.used} tone={display.tone} tick={display.tick} muted />
          ) : null}
          <div className="flex flex-col gap-0.5">
            <ContextWindowDetailsLines usage={usage} display={display} showHeadline={false} />
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
});

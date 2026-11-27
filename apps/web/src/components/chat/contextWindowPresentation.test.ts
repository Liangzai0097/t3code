import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { describe, expect, it } from "vite-plus/test";

import { deriveContextWindowDisplay } from "./contextWindowPresentation";

function snapshot(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  return {
    usedTokens: 50_000,
    totalProcessedTokens: null,
    maxTokens: 200_000,
    remainingTokens: 150_000,
    usedPercentage: 25,
    remainingPercentage: 75,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: 170_000,
    cost: null,
    updatedAt: "2026-10-30T12:00:00.000Z",
    ...overrides,
  };
}

describe("deriveContextWindowDisplay", () => {
  it("computes percentage, compaction tick, and summary for bounded context", () => {
    const display = deriveContextWindowDisplay(snapshot());
    expect(display).toEqual({
      maxTokens: 200_000,
      rawUsedPercentage: 25,
      used: 25,
      tone: null,
      threshold: 170_000,
      tick: 85,
      usedTokens: "50k",
      summaryValue: "50k / 200k",
    });
  });

  it("applies warning at 80% and error at 90%+", () => {
    expect(deriveContextWindowDisplay(snapshot({ usedPercentage: 79.4 })).tone).toBeNull();
    expect(deriveContextWindowDisplay(snapshot({ usedPercentage: 79.6 })).tone).toBe("warning");
    expect(deriveContextWindowDisplay(snapshot({ usedPercentage: 89.6 })).tone).toBe("error");
    expect(deriveContextWindowDisplay(snapshot({ usedPercentage: 112 })).used).toBe(100);
  });

  it("handles missing maxTokens cleanly", () => {
    const display = deriveContextWindowDisplay(
      snapshot({
        usedTokens: 42_000,
        maxTokens: null,
        usedPercentage: null,
        remainingTokens: null,
        remainingPercentage: null,
        autoCompactThreshold: null,
      }),
    );
    expect(display).toEqual({
      maxTokens: null,
      rawUsedPercentage: null,
      used: null,
      tone: null,
      threshold: null,
      tick: null,
      usedTokens: "42k",
      summaryValue: "42k",
    });
  });
});

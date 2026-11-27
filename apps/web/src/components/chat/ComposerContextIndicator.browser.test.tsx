import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { ComposerContextIndicator } from "./ComposerContextIndicator";
import { measureRestingComposerControls } from "./restingComposerControlsMeasurement";

function snapshot(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  return {
    usedTokens: 100_000,
    totalProcessedTokens: null,
    maxTokens: 200_000,
    remainingTokens: 100_000,
    usedPercentage: 50,
    remainingPercentage: 50,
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

it("renders a circular progress ring with tone thresholds and opens context details on click", async () => {
  await using screen = await render(<ComposerContextIndicator usage={snapshot()} />, {
    router: false,
  });

  const button = screen.getByRole("button", { name: "Context: 50% used" });
  await expect.element(button).toBeVisible();

  const circles = button.element().querySelectorAll("circle");
  expect(circles).toHaveLength(2);
  const progressCircle = circles[1]!;
  const circumference = Number(progressCircle.getAttribute("stroke-dasharray"));
  const offset = Number(progressCircle.getAttribute("stroke-dashoffset"));
  expect(offset).toBeCloseTo(circumference * 0.5, 2);

  await userEvent.click(button);
  await expect.element(page.getByText("50%")).toBeVisible();
  await expect.element(page.getByText("100,000 of 200,000 tokens")).toBeVisible();
  await expect
    .element(page.getByText("Compacts automatically at about 170,000 tokens."))
    .toBeVisible();

  await screen.rerender(<ComposerContextIndicator usage={snapshot()} hidden />);
  await expect.element(page.getByText("100,000 of 200,000 tokens")).not.toBeInTheDocument();
});

it("applies warning and error ring strokes and handles missing maxTokens", async () => {
  await using screen = await render(
    <ComposerContextIndicator
      usage={snapshot({ usedTokens: 170_000, usedPercentage: 85, remainingTokens: 30_000 })}
    />,
    { router: false },
  );

  const warningButton = screen.getByRole("button", { name: "Context: 85% used" });
  expect(warningButton.element().querySelectorAll("circle")[1]?.getAttribute("class")).toContain(
    "stroke-warning",
  );

  await screen.rerender(
    <ComposerContextIndicator
      usage={snapshot({ usedTokens: 190_000, usedPercentage: 95, remainingTokens: 10_000 })}
    />,
  );
  const errorButton = screen.getByRole("button", { name: "Context: 95% used" });
  expect(errorButton.element().querySelectorAll("circle")[1]?.getAttribute("class")).toContain(
    "stroke-error",
  );

  await screen.rerender(
    <ComposerContextIndicator
      usage={snapshot({
        usedTokens: 42_000,
        maxTokens: null,
        usedPercentage: null,
        remainingTokens: null,
        remainingPercentage: null,
        autoCompactThreshold: null,
      })}
    />,
  );
  const unknownMaxButton = screen.getByRole("button", { name: "Context: 42k tokens used" });
  const circles = unknownMaxButton.element().querySelectorAll("circle");
  expect(circles).toHaveLength(1);
  expect(circles[0]?.getAttribute("stroke-dasharray")).toBe("2.5 2.5");
});

it("includes the context indicator width in resting composer controls measurement", async () => {
  await using screen = await render(
    <div style={{ display: "flex", columnGap: "4px", alignItems: "center" }}>
      <ComposerContextIndicator usage={snapshot()} />
      <button type="button" data-chat-provider-model-picker="true" style={{ width: "120px" }}>
        <span data-chat-provider-model-picker-label="true">DeepSeek</span>
      </button>
    </div>,
    { router: false },
  );

  const controls = screen.container.firstElementChild as HTMLElement;
  const measurement = measureRestingComposerControls(controls);
  expect(measurement).not.toBeNull();
  // 28px indicator (w-7) + 4px column gap + 120px picker = 152px
  expect(measurement?.naturalFixedWidth).toBeCloseTo(152, 0);
});

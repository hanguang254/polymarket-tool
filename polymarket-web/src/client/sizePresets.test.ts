import { describe, expect, test } from "vitest";
import { formatPresetSize, presetSizeValue } from "./sizePresets.js";

describe("presetSizeValue", () => {
  test("uses USDC amount directly for market buys", () => {
    expect(
      presetSizeValue({
        side: "BUY",
        orderKind: "market",
        percent: 0.5,
        collateralBalance: 40,
        conditionalBalance: 10,
        price: 0.25
      })
    ).toBe(20);
  });

  test("converts USDC budget to shares for limit buys", () => {
    expect(
      presetSizeValue({
        side: "BUY",
        orderKind: "limit",
        percent: 0.25,
        collateralBalance: 40,
        conditionalBalance: 10,
        price: 0.5
      })
    ).toBe(20);
  });

  test("uses selected outcome token balance for sells", () => {
    expect(
      presetSizeValue({
        side: "SELL",
        orderKind: "market",
        percent: 0.75,
        collateralBalance: 40,
        conditionalBalance: 12,
        price: 0.5
      })
    ).toBe(9);
  });

  test("keeps a small buffer when using 100 percent", () => {
    expect(
      presetSizeValue({
        side: "BUY",
        orderKind: "market",
        percent: 1,
        collateralBalance: 100,
        conditionalBalance: 10,
        price: 0.5
      })
    ).toBe(99.5);
  });
});

describe("formatPresetSize", () => {
  test("formats values compactly for the size input", () => {
    expect(formatPresetSize(99.5)).toBe("99.5");
    expect(formatPresetSize(20)).toBe("20");
    expect(formatPresetSize(0.1234567)).toBe("0.123457");
  });
});

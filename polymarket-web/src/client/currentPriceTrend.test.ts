import { describe, expect, test } from "vitest";
import { appendCurrentPriceTrend, currentPriceRange } from "./currentPriceTrend.js";

describe("appendCurrentPriceTrend", () => {
  test("records one current price sample per second and caps history", () => {
    let history = appendCurrentPriceTrend({ key: "", points: [] }, "btc-1", 12.1, 1_000, 2, 1_000);
    history = appendCurrentPriceTrend(history, "btc-1", 12.2, 1_500, 2, 1_000);
    history = appendCurrentPriceTrend(history, "btc-1", 12.3, 2_000, 2, 1_000);
    history = appendCurrentPriceTrend(history, "btc-1", 12.4, 3_000, 2, 1_000);

    expect(history).toEqual({
      key: "btc-1",
      points: [
        { t: 2_000, value: 12.3 },
        { t: 3_000, value: 12.4 }
      ]
    });
  });

  test("starts a fresh history when the market key changes", () => {
    const history = appendCurrentPriceTrend(
      { key: "btc-1", points: [{ t: 1_000, value: 12.1 }] },
      "btc-2",
      -0.5,
      2_000
    );

    expect(history).toEqual({ key: "btc-2", points: [{ t: 2_000, value: -0.5 }] });
  });

  test("clears stale history for a new market while waiting for price", () => {
    const history = appendCurrentPriceTrend(
      { key: "btc-1", points: [{ t: 1_000, value: 12.1 }] },
      "btc-2",
      null,
      2_000
    );

    expect(history).toEqual({ key: "btc-2", points: [] });
  });
});

describe("currentPriceRange", () => {
  test("zooms around current price movement with a minimum span", () => {
    const range = currentPriceRange(
      [
        { t: 1_000, value: 12.7 },
        { t: 2_000, value: 12.8 }
      ],
      1
    );

    expect(range.min).toBeCloseTo(12.15);
    expect(range.max).toBeCloseTo(13.35);
  });
});

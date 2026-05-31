import { describe, expect, test } from "vitest";
import { appendDiffHistory, diffRange, filterDiffHistory, linePath } from "./diffChart.js";

describe("appendDiffHistory", () => {
  test("samples diff rows and caps history length", () => {
    let history = appendDiffHistory({}, [{ symbol: "BTC", diffMidPct: -0.1 }], 1_000, 2, 250);
    history = appendDiffHistory(history, [{ symbol: "BTC", diffMidPct: -0.11 }], 1_100, 2, 250);
    history = appendDiffHistory(history, [{ symbol: "BTC", diffMidPct: -0.12 }], 1_300, 2, 250);
    history = appendDiffHistory(history, [{ symbol: "BTC", diffMidPct: -0.13 }], 1_600, 2, 250);

    expect(history.BTC).toEqual([
      { t: 1_300, value: -0.12 },
      { t: 1_600, value: -0.13 }
    ]);
  });

  test("ignores null diff rows", () => {
    expect(appendDiffHistory({}, [{ symbol: "BTC", diffMidPct: null }], 1_000)).toEqual({});
  });
});

describe("diffRange", () => {
  test("zooms around visible values by default", () => {
    const range = diffRange({ BTC: [{ t: 1, value: -0.12 }], ETH: [{ t: 1, value: -0.14 }] });

    expect(range.min).toBeCloseTo(-0.142);
    expect(range.max).toBeCloseTo(-0.118);
  });

  test("can include zero for absolute spread context", () => {
    const range = diffRange({ BTC: [{ t: 1, value: -0.12 }], ETH: [{ t: 1, value: -0.14 }] }, { includeZero: true });

    expect(range.min).toBeCloseTo(-0.154);
    expect(range.max).toBeCloseTo(0.014);
  });

  test("uses a minimum span so tiny movements are visible", () => {
    const range = diffRange({ BTC: [{ t: 1, value: -0.157 }, { t: 2, value: -0.1569 }] }, { minSpan: 0.002 });

    expect(range.min).toBeCloseTo(-0.15815);
    expect(range.max).toBeCloseTo(-0.15575);
  });
});

describe("filterDiffHistory", () => {
  test("removes hidden symbols before charting", () => {
    expect(
      filterDiffHistory(
        {
          BTC: [{ t: 1, value: -0.1 }],
          ETH: [{ t: 1, value: -0.2 }]
        },
        ["ETH"]
      )
    ).toEqual({
      BTC: [{ t: 1, value: -0.1 }]
    });
  });
});

describe("linePath", () => {
  test("creates an svg polyline path", () => {
    expect(
      linePath(
        [
          { t: 1_000, value: -0.1 },
          { t: 1_250, value: -0.2 }
        ],
        100,
        40,
        { min: -0.2, max: 0 }
      )
    ).toBe("M 0.00 20.00 L 100.00 36.00");
  });
});

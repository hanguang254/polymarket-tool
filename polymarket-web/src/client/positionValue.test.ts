import { describe, expect, test } from "vitest";
import { markPositionToMarket, type PositionQuote } from "./positionValue.js";

describe("markPositionToMarket", () => {
  test("uses current bid prices to calculate live pnl and roi", () => {
    const quotes: Record<string, PositionQuote> = {
      "token-down": { bestBid: 0.82, lastTrade: { price: 0.81 } }
    };

    const marked = markPositionToMarket(
      {
        pnlUsdc: 0,
        roiPct: 0,
        exposures: [
          {
            tokenId: "token-down",
            outcome: "Down",
            shares: 13.333333,
            costUsdc: 10,
            proceedsUsdc: 0,
            netCostUsdc: 10
          }
        ]
      },
      quotes
    );

    expect(marked).toEqual({
      available: true,
      pnlUsdc: expect.any(Number),
      roiPct: expect.any(Number),
      valueUsdc: expect.any(Number),
      costUsdc: 10
    });
    expect(marked.pnlUsdc).toBeCloseTo(0.93333306);
    expect(marked.roiPct).toBeCloseTo(9.3333306);
    expect(marked.valueUsdc).toBeCloseTo(10.93333306);
  });

  test("uses total buy cost as roi basis after partial sells", () => {
    const marked = markPositionToMarket(
      {
        pnlUsdc: 0,
        roiPct: 0,
        exposures: [
          {
            tokenId: "token-up",
            outcome: "Up",
            shares: 7,
            costUsdc: 4,
            proceedsUsdc: 2.1,
            netCostUsdc: 1.9
          }
        ]
      },
      { "token-up": { bestBid: 0.65 } }
    );

    expect(marked.pnlUsdc).toBeCloseTo(2.65);
    expect(marked.roiPct).toBeCloseTo(66.25);
    expect(marked.costUsdc).toBe(4);
  });

  test("falls back to PolyEdge pnl when the current book is missing", () => {
    expect(
      markPositionToMarket(
        {
          pnlUsdc: 1.25,
          roiPct: 12.5,
          exposures: []
        },
        {}
      )
    ).toEqual({
      available: false,
      pnlUsdc: 1.25,
      roiPct: 12.5,
      valueUsdc: null,
      costUsdc: null
    });
  });
});

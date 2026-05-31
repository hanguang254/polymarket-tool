import { describe, expect, test } from "vitest";
import {
  computeCurrentUpDownSlug,
  computeNextRolloverSlug,
  currentUpDownCandidateSlugs,
  isUpDownInterval,
  normalizeMarketPayload,
  rolloverTimeMsForMarket,
  selectLatestUpDownEvent
} from "./polymarket.js";

describe("normalizeMarketPayload", () => {
  test("maps Gamma market token ids to Up and Down outcomes", () => {
    const market = normalizeMarketPayload({
      id: "100",
      slug: "btc-updown-15m",
      question: "Bitcoin Up or Down?",
      conditionId: "0xcondition",
      clobTokenIds: "[\"yes-token\",\"no-token\"]",
      outcomes: "[\"Up\",\"Down\"]",
      orderPriceMinTickSize: 0.001,
      negRisk: false
    });

    expect(market).toMatchObject({
      id: "100",
      slug: "btc-updown-15m",
      question: "Bitcoin Up or Down?",
      conditionId: "0xcondition",
      tickSize: "0.001",
      negRisk: false,
      outcomes: [
        { name: "Up", assetId: "yes-token" },
        { name: "Down", assetId: "no-token" }
      ]
    });
  });
});

describe("computeNextRolloverSlug", () => {
  test("advances timed up/down slugs by their interval", () => {
    expect(computeNextRolloverSlug("btc-updown-15m-1770000000")).toBe("btc-updown-15m-1770000900");
    expect(computeNextRolloverSlug("eth-updown-5m-1770000000")).toBe("eth-updown-5m-1770000300");
    expect(computeNextRolloverSlug("sol-updown-1h-1770000000")).toBe("sol-updown-1h-1770003600");
  });

  test("returns null for markets without a timed slug", () => {
    expect(computeNextRolloverSlug("will-bitcoin-hit-100k")).toBeNull();
  });
});

describe("computeCurrentUpDownSlug", () => {
  test("uses the current interval boundary for dropdown-selected markets", () => {
    expect(computeCurrentUpDownSlug("BTC", "5m", 1_780_190_720_000)).toBe("btc-updown-5m-1780190700");
    expect(computeCurrentUpDownSlug("ETH", "15m", 1_780_190_720_000)).toBe("eth-updown-15m-1780190100");
  });
});

describe("currentUpDownCandidateSlugs", () => {
  test("tries the current official window before adjacent fallbacks", () => {
    expect(currentUpDownCandidateSlugs("BTC", "5m", Date.parse("2026-05-31T02:21:45.000Z"))).toEqual([
      "btc-updown-5m-1780194000",
      "btc-updown-5m-1780193700",
      "btc-updown-5m-1780194300"
    ]);
  });
});

describe("isUpDownInterval", () => {
  test("accepts supported dropdown/API intervals only", () => {
    expect(isUpDownInterval("5m")).toBe(true);
    expect(isUpDownInterval("15m")).toBe(true);
    expect(isUpDownInterval("30m")).toBe(false);
  });
});

describe("selectLatestUpDownEvent", () => {
  test("selects the nearest future active event matching symbol and interval", () => {
    const event = selectLatestUpDownEvent(
      [
        { slug: "eth-updown-5m-1780190700", endDate: "2026-05-31T01:30:00Z", closed: false },
        { slug: "btc-updown-15m-1780190100", endDate: "2026-05-31T01:30:00Z", closed: false },
        { slug: "btc-updown-5m-1780190700", endDate: "2026-05-31T01:30:00Z", closed: false },
        { slug: "btc-updown-5m-1780191000", endDate: "2026-05-31T01:35:00Z", closed: false }
      ],
      "BTC",
      "5m",
      Date.parse("2026-05-31T01:29:00Z")
    );

    expect(event?.slug).toBe("btc-updown-5m-1780190700");
  });

  test("falls back to the highest timestamp when all matching events look stale", () => {
    const event = selectLatestUpDownEvent(
      [
        { slug: "btc-updown-5m-1780190100", endDate: "2026-05-31T01:20:00Z", closed: false },
        { slug: "btc-updown-5m-1780190700", endDate: "2026-05-31T01:30:00Z", closed: false }
      ],
      "btc",
      "5m",
      Date.parse("2026-05-31T01:35:00Z")
    );

    expect(event?.slug).toBe("btc-updown-5m-1780190700");
  });
});

describe("rolloverTimeMsForMarket", () => {
  test("uses endDate when Gamma provides it", () => {
    expect(
      rolloverTimeMsForMarket({
        id: "100",
        slug: "btc-updown-15m-1770000000",
        eventSlug: "btc-updown-15m-1770000000",
        question: "Bitcoin Up or Down?",
        conditionId: "0xcondition",
        outcomes: [],
        tickSize: "0.01",
        negRisk: false,
        active: true,
        closed: false,
        endDate: "2026-01-01T00:00:00.000Z"
      })
    ).toBe(Date.parse("2026-01-01T00:00:00.000Z") + 1_000);
  });
});

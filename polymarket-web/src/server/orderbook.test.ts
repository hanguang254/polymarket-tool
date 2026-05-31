import { afterEach, describe, expect, test, vi } from "vitest";
import { OrderBookStore } from "./orderbook.js";

describe("OrderBookStore", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("applies book snapshots with descending bids and ascending asks", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_001_234);
    const store = new OrderBookStore();

    store.applyMessage({
      event_type: "book",
      asset_id: "yes-token",
      market: "0xmarket",
      bids: [
        { price: "0.48", size: "10" },
        { price: "0.52", size: "7" },
        { price: "0.50", size: "12" }
      ],
      asks: [
        { price: "0.58", size: "4" },
        { price: "0.54", size: "2" },
        { price: "0.56", size: "3" }
      ],
      timestamp: "1760000000000"
    });

    const snapshot = store.getSnapshot("yes-token");

    expect(snapshot?.bids.map((level) => level.price)).toEqual([0.52, 0.5, 0.48]);
    expect(snapshot?.asks.map((level) => level.price)).toEqual([0.54, 0.56, 0.58]);
    expect(snapshot?.bestBid).toBe(0.52);
    expect(snapshot?.bestAsk).toBe(0.54);
    expect(snapshot?.spread).toBeCloseTo(0.02);
    expect(snapshot?.receivedAt).toBe(1_760_000_001_234);
  });

  test("applies price changes and removes zero-size levels", () => {
    const store = new OrderBookStore();

    store.applyMessage({
      event_type: "book",
      asset_id: "yes-token",
      market: "0xmarket",
      bids: [{ price: "0.48", size: "10" }],
      asks: [{ price: "0.54", size: "2" }],
      timestamp: "1760000000000"
    });

    store.applyMessage({
      event_type: "price_change",
      market: "0xmarket",
      price_changes: [
        { asset_id: "yes-token", price: "0.49", size: "5", side: "BUY" },
        { asset_id: "yes-token", price: "0.54", size: "0", side: "SELL" },
        { asset_id: "yes-token", price: "0.55", size: "8", side: "SELL" }
      ],
      timestamp: "1760000000100"
    });

    const snapshot = store.getSnapshot("yes-token");

    expect(snapshot?.bids.map((level) => [level.price, level.size])).toEqual([
      [0.49, 5],
      [0.48, 10]
    ]);
    expect(snapshot?.asks.map((level) => [level.price, level.size])).toEqual([[0.55, 8]]);
    expect(snapshot?.updatedAt).toBe(1760000000100);
  });

  test("normalizes second timestamps while keeping receive time separate", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_001_234);
    const store = new OrderBookStore();

    store.applyMessage({
      event_type: "book",
      asset_id: "yes-token",
      market: "0xmarket",
      bids: [{ price: "0.48", size: "10" }],
      asks: [{ price: "0.54", size: "2" }],
      timestamp: "1760000000"
    });

    const snapshot = store.getSnapshot("yes-token");

    expect(snapshot?.updatedAt).toBe(1_760_000_000_000);
    expect(snapshot?.receivedAt).toBe(1_760_000_001_234);
  });

  test("applies REST book snapshots through the same sorted book path", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_002_000);
    const store = new OrderBookStore();

    store.applySnapshot({
      asset_id: "yes-token",
      market: "0xmarket",
      bids: [
        { price: "0.49", size: "6" },
        { price: "0.50", size: "4" }
      ],
      asks: [{ price: "0.51", size: "8" }],
      timestamp: "1760000001"
    });

    const snapshot = store.getSnapshot("yes-token");

    expect(snapshot?.bestBid).toBe(0.5);
    expect(snapshot?.bestAsk).toBe(0.51);
    expect(snapshot?.updatedAt).toBe(1_760_000_001_000);
    expect(snapshot?.receivedAt).toBe(1_760_000_002_000);
  });

  test("treats best bid ask messages as authoritative for top-of-book prices", () => {
    const store = new OrderBookStore();

    store.applyMessage({
      event_type: "book",
      asset_id: "yes-token",
      market: "0xmarket",
      bids: [
        { price: "0.58", size: "10" },
        { price: "0.57", size: "7" }
      ],
      asks: [
        { price: "0.60", size: "4" },
        { price: "0.61", size: "6" }
      ],
      timestamp: "1760000000000"
    });

    store.applyMessage({
      event_type: "best_bid_ask",
      asset_id: "yes-token",
      market: "0xmarket",
      best_bid: "0.57",
      best_ask: "0.61",
      timestamp: "1760000000100"
    });

    const snapshot = store.getSnapshot("yes-token");

    expect(snapshot?.bestBid).toBe(0.57);
    expect(snapshot?.bestAsk).toBe(0.61);
  });
});

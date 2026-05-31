import { describe, expect, test } from "vitest";
import { resolveTradePrice, type QuoteBook } from "./orderPricing.js";

const book: QuoteBook = {
  bestAsk: 0.57,
  bestBid: 0.55
};

describe("resolveTradePrice", () => {
  test("uses the best maker quote for best-price limit orders", () => {
    expect(resolveTradePrice("limit", "BUY", "0.42", book)).toBe(0.55);
    expect(resolveTradePrice("limit", "SELL", "0.43", book)).toBe(0.57);
  });

  test("uses the manual price for custom limit orders", () => {
    expect(resolveTradePrice("limit", "BUY", "0.42", book, "custom")).toBe(0.42);
    expect(resolveTradePrice("limit", "SELL", "0.43", book, "custom")).toBe(0.43);
  });

  test("falls back to the manual price when a limit quote is missing", () => {
    expect(resolveTradePrice("limit", "BUY", "0.42", { bestBid: null, bestAsk: 0.57 })).toBe(0.42);
    expect(resolveTradePrice("limit", "SELL", "0.43", { bestBid: 0.55, bestAsk: null })).toBe(0.43);
  });

  test("uses the top of book for market orders", () => {
    expect(resolveTradePrice("market", "BUY", "0.42", book)).toBe(0.57);
    expect(resolveTradePrice("market", "SELL", "0.42", book)).toBe(0.55);
  });
});

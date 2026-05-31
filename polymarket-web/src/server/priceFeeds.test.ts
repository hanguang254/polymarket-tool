import { describe, expect, test } from "vitest";
import {
  PriceFeedState,
  buildBinanceCombinedUrl,
  buildChainlinkSubscribeMessage,
  parseBinanceBookTicker,
  parseBinanceTrade,
  parseChainlinkPrice
} from "./priceFeeds.js";

describe("priceFeeds", () => {
  test("builds Binance combined stream URLs while preserving bookTicker case", () => {
    expect(
      buildBinanceCombinedUrl("wss://stream.binance.com:9443", [
        "btcusdt@trade",
        "ethusdt@bookTicker"
      ])
    ).toBe("wss://stream.binance.com:9443/stream?streams=btcusdt@trade/ethusdt@bookTicker");
  });

  test("subscribes to Chainlink RTDS crypto price updates", () => {
    expect(JSON.parse(buildChainlinkSubscribeMessage()).subscriptions[0]).toMatchObject({
      topic: "crypto_prices_chainlink",
      type: "*",
      filters: ""
    });
  });

  test("updates rows from Binance trade, Binance book, and Chainlink messages", () => {
    const state = new PriceFeedState(["BTC"]);
    const receivedAt = 1_800_000;

    state.applyBinanceTrade(
      parseBinanceTrade(
        JSON.stringify({
          stream: "btcusdt@trade",
          data: { e: "trade", E: 1_799_980, s: "BTCUSDT", t: 12, p: "100", q: "0.1", T: 1_799_979, m: false }
        })
      ),
      receivedAt
    );
    state.applyBinanceBook(
      parseBinanceBookTicker(
        JSON.stringify({
          stream: "btcusdt@bookTicker",
          data: { u: 9, s: "BTCUSDT", b: "199.0", B: "2", a: "201.0", A: "3" }
        })
      ),
      receivedAt
    );
    state.applyChainlink(
      parseChainlinkPrice(
        JSON.stringify({
          topic: "crypto_prices_chainlink",
          type: "update",
          timestamp: 1_799_995,
          payload: { symbol: "btc/usd", value: "110", timestamp: 1_799_970 }
        })
      ),
      receivedAt
    );

    expect(state.snapshot(receivedAt + 50)[0]).toMatchObject({
      symbol: "BTC",
      binanceTradePrice: 100,
      binanceTradeLagMs: 20,
      binanceMidPrice: 200,
      binanceMidAgeMs: 50,
      binanceBidPrice: 199,
      binanceBidQuantity: 2,
      binanceAskPrice: 201,
      binanceAskQuantity: 3,
      chainlinkPrice: 110,
      chainlinkLagMs: 30,
      chainlinkRelayLagMs: 25
    });
    expect(state.snapshot(receivedAt + 50)[0].diffMidPct).toBeCloseTo(10, 4);
  });
});

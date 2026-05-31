import { describe, expect, test } from "vitest";
import { tradeResultToLedgerRecord } from "./tradeLedger.js";
import type { TradeResult } from "./trading.js";

describe("tradeResultToLedgerRecord", () => {
  test("captures exchange order and trade ids from a submitted response", () => {
    const result: TradeResult = {
      status: "submitted",
      assetId: "asset-up",
      outcome: "Up",
      side: "BUY",
      orderKind: "limit",
      orderType: "GTC",
      price: 0.52,
      size: 10,
      marketId: "condition-1",
      marketSlug: "btc-updown-5m-1",
      question: "BTC Up or Down",
      submittedAt: "2026-05-31T00:00:00.000Z",
      response: {
        orderID: "0xorder",
        tradeIDs: ["trade-1", "trade-2"],
        status: "live",
        success: true
      }
    };

    expect(tradeResultToLedgerRecord(result, "local-1")).toMatchObject({
      localId: "local-1",
      exchangeOrderId: "0xorder",
      exchangeTradeIds: ["trade-1", "trade-2"],
      exchangeStatus: "live",
      marketId: "condition-1",
      price: 0.52,
      size: 10
    });
  });
});

import { describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JsonTradeLedger, tradeResultToLedgerRecord } from "./tradeLedger.js";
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

describe("JsonTradeLedger", () => {
  test("replaces records after background CLOB trade sync", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pm-ledger-"));
    try {
      const ledger = new JsonTradeLedger(path.join(dir, "trade-ledger.json"));
      const record = await ledger.append({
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
          status: "live",
          success: true
        }
      });

      await ledger.replace([{ ...record, exchangeStatus: "matched", response: { status: "matched" } }]);

      await expect(ledger.list()).resolves.toMatchObject([
        {
          exchangeOrderId: "0xorder",
          exchangeStatus: "matched",
          response: { status: "matched" }
        }
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

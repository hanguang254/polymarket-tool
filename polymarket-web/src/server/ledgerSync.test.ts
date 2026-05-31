import { describe, expect, test } from "vitest";
import { ledgerMatchedTrades, mergeLedgerOpenOrders, syncLedgerRecordsFromTrades } from "./ledgerSync.js";
import type { OpenOrderView } from "./openOrders.js";
import type { TradeLedgerRecord } from "./tradeLedger.js";

const baseRecord: TradeLedgerRecord = {
  localId: "local-1",
  exchangeOrderId: "0xorder1",
  exchangeTradeIds: [],
  exchangeStatus: "matched",
  recordedAt: "2026-05-31T10:00:01.000Z",
  status: "submitted",
  assetId: "asset-up",
  outcome: "Up",
  marketId: "condition-1",
  marketSlug: "btc-updown",
  question: "BTC Up or Down",
  side: "BUY",
  orderKind: "limit",
  orderType: "GTC",
  price: 0.78,
  size: 10,
  response: {
    orderID: "0xorder1",
    takingAmount: "10",
    makingAmount: "7.8",
    status: "matched",
    success: true
  },
  submittedAt: "2026-05-31T10:00:00.000Z"
};

describe("ledgerMatchedTrades", () => {
  test("turns matched ledger records into temporary CLOB-like trades", () => {
    expect(ledgerMatchedTrades([baseRecord], [], "condition-1")).toEqual([
      expect.objectContaining({
        id: "local:local-1",
        market: "condition-1",
        asset_id: "asset-up",
        outcome: "Up",
        side: "BUY",
        size: "10",
        price: "0.78",
        status: "LOCAL_MATCHED",
        trader_side: "TAKER"
      })
    ]);
  });

  test("does not duplicate a ledger fill once CLOB trades include that order id", () => {
    const trades = [
      {
        id: "trade-1",
        taker_order_id: "0xorder1",
        market: "condition-1",
        asset_id: "asset-up"
      }
    ];

    expect(ledgerMatchedTrades([baseRecord], trades, "condition-1")).toEqual([]);
  });
});

describe("mergeLedgerOpenOrders", () => {
  test("shows recent live ledger orders while CLOB open orders are still indexing", () => {
    const liveRecord = { ...baseRecord, exchangeStatus: "live", response: { status: "live" } };

    expect(
      mergeLedgerOpenOrders([], [liveRecord], {
        market: "condition-1",
        nowMs: Date.parse("2026-05-31T10:00:30.000Z")
      })
    ).toEqual([
      expect.objectContaining({
        id: "0xorder1",
        status: "LOCAL_SYNC",
        market: "condition-1",
        assetId: "asset-up",
        side: "BUY",
        price: 0.78,
        originalSize: 10,
        remainingSize: 10
      })
    ]);
  });

  test("does not duplicate official open orders or keep stale local live fallbacks", () => {
    const official: OpenOrderView = {
      id: "0xorder1",
      status: "LIVE",
      market: "condition-1",
      assetId: "asset-up",
      outcome: "Up",
      side: "BUY",
      price: 0.78,
      originalSize: 10,
      matchedSize: 0,
      remainingSize: 10,
      createdAt: "2026-05-31T10:00:00.000Z",
      orderType: "GTC"
    };
    const liveRecord = { ...baseRecord, exchangeStatus: "live", response: { status: "live" } };

    expect(
      mergeLedgerOpenOrders([official], [liveRecord], {
        market: "condition-1",
        nowMs: Date.parse("2026-05-31T10:00:30.000Z")
      })
    ).toEqual([official]);
    expect(
      mergeLedgerOpenOrders([], [liveRecord], {
        market: "condition-1",
        nowMs: Date.parse("2026-05-31T10:05:00.000Z"),
        ttlMs: 60_000
      })
    ).toEqual([]);
  });

  test("hides local live fallbacks once the order appears in CLOB trades", () => {
    const liveRecord = { ...baseRecord, exchangeStatus: "live", response: { status: "live" } };

    expect(
      mergeLedgerOpenOrders([], [liveRecord], {
        market: "condition-1",
        nowMs: Date.parse("2026-05-31T10:00:20.000Z"),
        officialTrades: [
          {
            id: "trade-1",
            market: "condition-1",
            maker_orders: [
              {
                order_id: "0xorder1",
                asset_id: "asset-up"
              }
            ]
          }
        ]
      })
    ).toEqual([]);
  });
});

describe("syncLedgerRecordsFromTrades", () => {
  test("marks live ledger orders as matched when CLOB trades include the order id", () => {
    const liveRecord = { ...baseRecord, exchangeStatus: "live", exchangeTradeIds: [], response: { status: "live" } };

    const result = syncLedgerRecordsFromTrades([liveRecord], [
      {
        id: "trade-1",
        taker_order_id: "0xorder1",
        size: "5",
        price: "0.66",
        transaction_hash: "0xtx"
      }
    ]);

    expect(result.changed).toBe(true);
    expect(result.records[0]).toMatchObject({
      exchangeStatus: "matched",
      exchangeTradeIds: ["trade-1"],
      response: {
        status: "matched",
        success: true,
        takingAmount: "5",
        makingAmount: "3.3",
        tradeIDs: ["trade-1"],
        transactionsHashes: ["0xtx"]
      }
    });
  });

  test("uses sell-side taking and making amounts when syncing sells", () => {
    const liveRecord = {
      ...baseRecord,
      side: "SELL" as const,
      exchangeStatus: "live",
      exchangeTradeIds: [],
      response: { status: "live" }
    };

    const result = syncLedgerRecordsFromTrades([liveRecord], [
      {
        id: "trade-1",
        taker_order_id: "0xorder1",
        size: "5",
        price: "0.1"
      }
    ]);

    expect(result.records[0].response).toMatchObject({
      takingAmount: "0.5",
      makingAmount: "5"
    });
  });
});

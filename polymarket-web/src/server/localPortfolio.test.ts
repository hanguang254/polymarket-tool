import { describe, expect, test, vi } from "vitest";
import { createLocalPortfolioService, summarizeLocalPositions, type LocalPortfolioExecutor } from "./localPortfolio.js";
import type { TradingConfig } from "./trading.js";

const config: TradingConfig = {
  tradingEnabled: true,
  clobHost: "https://clob.polymarket.com",
  chainId: 137,
  rpcUrl: "https://polygon-rpc.com",
  privateKey: "0x0000000000000000000000000000000000000000000000000000000000000001",
  funderAddress: "0x0000000000000000000000000000000000000001",
  signatureType: 3
};

describe("summarizeLocalPositions", () => {
  test("calculates shares and pnl from CLOB trades using current bid marks", () => {
    const result = summarizeLocalPositions({
      trades: [
        {
          id: "trade-1",
          market: "condition-1",
          asset_id: "asset-up",
          outcome: "Up",
          side: "BUY",
          size: "10",
          price: "0.40",
          status: "CONFIRMED",
          match_time: "1770000000"
        },
        {
          id: "trade-2",
          market: "condition-1",
          asset_id: "asset-up",
          outcome: "Up",
          side: "SELL",
          size: "3",
          price: "0.70",
          status: "CONFIRMED",
          match_time: "1770000060"
        }
      ],
      books: [
        {
          assetId: "asset-up",
          market: "condition-1",
          bids: [],
          asks: [],
          bestBid: 0.65,
          bestAsk: 0.66,
          spread: 0.01,
          updatedAt: 1,
          receivedAt: 1
        }
      ],
      market: {
        conditionId: "condition-1",
        question: "BTC Up or Down",
        outcomes: [{ assetId: "asset-up", name: "Up" }]
      }
    });

    expect(result.positions).toHaveLength(1);
    expect(result.positions[0]).toMatchObject({
      marketId: "condition-1",
      question: "BTC Up or Down",
      pnlUsdc: 2.65,
      roiPct: 66.25,
      volumeUsdc: 6.1
    });
    expect(result.positions[0].exposures[0]).toMatchObject({
      tokenId: "asset-up",
      shares: 7,
      costUsdc: 4,
      proceedsUsdc: 2.1,
      netCostUsdc: 1.9
    });
  });

  test("uses maker order side and matched amount for maker fills", () => {
    const result = summarizeLocalPositions({
      trades: [
        {
          id: "trade-1",
          market: "condition-1",
          asset_id: "asset-up",
          outcome: "Up",
          side: "BUY",
          size: "10",
          price: "0.40",
          status: "TRADE_STATUS_CONFIRMED",
          trader_side: "TAKER",
          match_time: "1770000000"
        },
        {
          id: "trade-2",
          market: "condition-1",
          asset_id: "asset-up",
          outcome: "Up",
          side: "BUY",
          size: "4",
          price: "0.70",
          status: "TRADE_STATUS_CONFIRMED",
          trader_side: "MAKER",
          match_time: "1770000060",
          maker_orders: [
            {
              asset_id: "asset-up",
              outcome: "Up",
              side: "SELL",
              matched_amount: "4",
              price: "0.70"
            }
          ]
        }
      ],
      books: [
        {
          assetId: "asset-up",
          market: "condition-1",
          bids: [],
          asks: [],
          bestBid: 0.65,
          bestAsk: 0.66,
          spread: 0.01,
          updatedAt: 1,
          receivedAt: 1
        }
      ],
      market: {
        conditionId: "condition-1",
        question: "BTC Up or Down",
        outcomes: [{ assetId: "asset-up", name: "Up" }]
      }
    });

    expect(result.positions).toHaveLength(1);
    expect(result.positions[0]).toMatchObject({
      pnlUsdc: 2.7,
      roiPct: 67.5,
      volumeUsdc: 6.8
    });
    expect(result.positions[0].exposures[0]).toMatchObject({
      shares: 6,
      costUsdc: 4,
      proceedsUsdc: 2.8,
      netCostUsdc: 1.2
    });
  });

  test("ignores live order submissions that are not confirmed trades", () => {
    const result = summarizeLocalPositions({
      trades: [
        {
          market: "condition-1",
          assetId: "asset-up",
          outcome: "Up",
          side: "BUY",
          size: 10,
          price: 0.4,
          status: "live"
        }
      ],
      books: [],
      market: {
        conditionId: "condition-1",
        question: "BTC Up or Down",
        outcomes: [{ assetId: "asset-up", name: "Up" }]
      }
    });

    expect(result.positions).toEqual([]);
  });
});

describe("createLocalPortfolioService", () => {
  test("loads CLOB trades and open orders through the executor", async () => {
    const executor: LocalPortfolioExecutor = {
      listTrades: vi.fn().mockResolvedValue([]),
      listOpenOrders: vi.fn().mockResolvedValue([])
    };
    const service = createLocalPortfolioService(config, executor);

    await expect(service.snapshot({ market: { conditionId: "condition-1", question: "BTC Up", outcomes: [] }, books: [] })).resolves.toMatchObject({
      enabled: true,
      source: "clob_local",
      positions: [],
      openOrders: []
    });
    expect(executor.listTrades).toHaveBeenCalledWith({ market: "condition-1" });
    expect(executor.listOpenOrders).toHaveBeenCalledWith({ market: "condition-1" });
  });

  test("uses matched ledger records as a temporary position while CLOB trade indexing catches up", async () => {
    const executor: LocalPortfolioExecutor = {
      listTrades: vi.fn().mockResolvedValue([]),
      listOpenOrders: vi.fn().mockResolvedValue([])
    };
    const service = createLocalPortfolioService(config, executor);

    await expect(
      service.snapshot({
        market: {
          conditionId: "condition-1",
          question: "BTC Up",
          outcomes: [{ assetId: "asset-up", name: "Up" }]
        },
        books: [
          {
            assetId: "asset-up",
            market: "condition-1",
            bids: [],
            asks: [],
            bestBid: 0.8,
            bestAsk: 0.81,
            spread: 0.01,
            updatedAt: 1,
            receivedAt: 1
          }
        ],
        ledgerRecords: [
          {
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
            question: "BTC Up",
            side: "BUY",
            orderKind: "limit",
            orderType: "GTC",
            price: 0.78,
            size: 10,
            response: { status: "matched", takingAmount: "10", makingAmount: "7.8" },
            submittedAt: "2026-05-31T10:00:00.000Z"
          }
        ]
      })
    ).resolves.toMatchObject({
      positions: [
        {
          marketId: "condition-1",
          pnlUsdc: 0.2,
          exposures: [
            {
              tokenId: "asset-up",
              shares: 10,
              costUsdc: 7.8
            }
          ]
        }
      ]
    });
  });
});

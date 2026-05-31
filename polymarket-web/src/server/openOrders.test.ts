import { describe, expect, test, vi } from "vitest";
import { createOpenOrderService, normalizeOpenOrdersPayload, type OpenOrderExecutor } from "./openOrders.js";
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

describe("normalizeOpenOrdersPayload", () => {
  test("maps CLOB open orders and calculates remaining size", () => {
    expect(
      normalizeOpenOrdersPayload([
        {
          id: "order-1",
          status: "LIVE",
          owner: "0xowner",
          maker_address: "0xmaker",
          market: "condition-1",
          asset_id: "asset-1",
          side: "BUY",
          original_size: "10",
          size_matched: "2.5",
          price: "0.42",
          associate_trades: [],
          outcome: "Up",
          created_at: 1_770_000_000,
          expiration: "0",
          order_type: "GTC"
        }
      ])
    ).toEqual([
      {
        id: "order-1",
        status: "LIVE",
        market: "condition-1",
        assetId: "asset-1",
        outcome: "Up",
        side: "BUY",
        price: 0.42,
        originalSize: 10,
        matchedSize: 2.5,
        remainingSize: 7.5,
        createdAt: "2026-02-02T02:40:00.000Z",
        orderType: "GTC"
      }
    ]);
  });
});

describe("createOpenOrderService", () => {
  test("lists and cancels open orders through the executor", async () => {
    const executor: OpenOrderExecutor = {
      listOpenOrders: vi.fn().mockResolvedValue([]),
      cancelOrder: vi.fn().mockResolvedValue({ canceled: true })
    };
    const service = createOpenOrderService(config, executor);

    await expect(service.list()).resolves.toEqual({ enabled: true, orders: [] });
    await expect(service.cancel("order-1")).resolves.toEqual({ canceled: true });
    expect(executor.listOpenOrders).toHaveBeenCalledOnce();
    expect(executor.cancelOrder).toHaveBeenCalledWith("order-1");
  });
});

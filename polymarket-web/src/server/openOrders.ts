import type { OpenOrder, OpenOrderParams } from "@polymarket/clob-client-v2";
import { createAuthenticatedClobClient, type TradingConfig } from "./trading.js";

export interface OpenOrderView {
  id: string;
  status: string;
  market: string;
  assetId: string;
  outcome: string;
  side: string;
  price: number;
  originalSize: number;
  matchedSize: number;
  remainingSize: number;
  createdAt: string;
  orderType: string;
}

export interface OpenOrdersPayload {
  enabled: boolean;
  reason?: "trading_disabled" | "missing_private_key" | "missing_rpc_url";
  orders: OpenOrderView[];
}

export interface OpenOrderExecutor {
  listOpenOrders(params?: OpenOrderParams): Promise<OpenOrder[]>;
  cancelOrder(orderId: string): Promise<unknown>;
}

function numberFromString(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dateFromExchangeTimestamp(value: number): string {
  const ms = value < 10_000_000_000 ? value * 1000 : value;
  return new Date(ms).toISOString();
}

export function normalizeOpenOrdersPayload(orders: OpenOrder[]): OpenOrderView[] {
  return orders.map((order) => {
    const originalSize = numberFromString(order.original_size);
    const matchedSize = numberFromString(order.size_matched);

    return {
      id: order.id,
      status: order.status,
      market: order.market,
      assetId: order.asset_id,
      outcome: order.outcome,
      side: order.side,
      price: numberFromString(order.price),
      originalSize,
      matchedSize,
      remainingSize: Math.max(0, originalSize - matchedSize),
      createdAt: dateFromExchangeTimestamp(order.created_at),
      orderType: order.order_type
    };
  });
}

export function createClobOpenOrderExecutor(config: TradingConfig): OpenOrderExecutor {
  let clientPromise: ReturnType<typeof createAuthenticatedClobClient> | null = null;

  function client() {
    if (!clientPromise) {
      clientPromise = createAuthenticatedClobClient(config).catch((error) => {
        clientPromise = null;
        throw error;
      });
    }
    return clientPromise;
  }

  return {
    async listOpenOrders(params?: OpenOrderParams): Promise<OpenOrder[]> {
      return (await client()).getOpenOrders(params);
    },
    async cancelOrder(orderId: string): Promise<unknown> {
      return (await client()).cancelOrder({ orderID: orderId });
    }
  };
}

function unavailableReason(config: TradingConfig): OpenOrdersPayload["reason"] | null {
  if (!config.tradingEnabled) {
    return "trading_disabled";
  }
  if (!config.privateKey.trim()) {
    return "missing_private_key";
  }
  if (!config.rpcUrl.trim()) {
    return "missing_rpc_url";
  }
  return null;
}

function assertOpenOrdersConfigured(config: TradingConfig): void {
  const reason = unavailableReason(config);
  if (reason === "trading_disabled") {
    throw new Error("TRADING_ENABLED=true is required before live open orders can be managed.");
  }
  if (reason === "missing_private_key") {
    throw new Error("PRIVATE_KEY is required before live open orders can be managed.");
  }
  if (reason === "missing_rpc_url") {
    throw new Error("POLYGON_RPC_URL or RPC_URL is required before live open orders can be managed.");
  }
}

export function createOpenOrderService(config: TradingConfig, executor = createClobOpenOrderExecutor(config)) {
  return {
    async list(params?: OpenOrderParams): Promise<OpenOrdersPayload> {
      const reason = unavailableReason(config);
      if (reason) {
        return { enabled: false, reason, orders: [] };
      }

      const orders = await executor.listOpenOrders(params);
      return { enabled: true, orders: normalizeOpenOrdersPayload(orders) };
    },
    async cancel(orderId: string): Promise<unknown> {
      const trimmed = orderId.trim();
      if (!trimmed) {
        throw new Error("orderId is required.");
      }

      assertOpenOrdersConfigured(config);
      return executor.cancelOrder(trimmed);
    }
  };
}

import type { OpenOrder, OpenOrderParams, Trade, TradeParams } from "@polymarket/clob-client-v2";
import { ledgerMatchedTrades, mergeLedgerOpenOrders } from "./ledgerSync.js";
import { normalizeOpenOrdersPayload, type OpenOrderView } from "./openOrders.js";
import type { OrderBookSnapshot } from "./orderbook.js";
import type { PositionExposure, PositionView } from "./positions.js";
import type { TradeLedgerRecord } from "./tradeLedger.js";
import { createAuthenticatedClobClient, type TradingConfig } from "./trading.js";

export interface LocalPortfolioMarket {
  conditionId: string;
  question: string;
  outcomes: Array<{
    assetId: string;
    name: string;
  }>;
}

export interface LocalPortfolioInput {
  trades: unknown[];
  books: OrderBookSnapshot[];
  market?: LocalPortfolioMarket;
}

export interface LocalPortfolioSummary {
  positions: PositionView[];
}

export interface LocalPortfolioResponse extends LocalPortfolioSummary {
  enabled: boolean;
  source: "clob_local";
  reason?: "trading_disabled" | "missing_private_key" | "missing_rpc_url";
  totalCount: number;
  openOrders: OpenOrderView[];
  lastSyncedAt: string;
}

export interface LocalPortfolioExecutor {
  listTrades(params?: TradeParams): Promise<Trade[]>;
  listOpenOrders(params?: OpenOrderParams): Promise<OpenOrder[]>;
}

export interface LocalPortfolioSnapshotOptions {
  books: OrderBookSnapshot[];
  market?: LocalPortfolioMarket;
  ledgerRecords?: TradeLedgerRecord[];
  trades?: Trade[];
}

interface ExposureAccumulator extends PositionExposure {
  lastTradeMs: number;
}

interface PositionAccumulator {
  marketId: string;
  question: string;
  exposures: Map<string, ExposureAccumulator>;
  lastTradeMs: number;
}

export function summarizeLocalPositions(input: LocalPortfolioInput): LocalPortfolioSummary {
  const books = new Map(input.books.map((book) => [book.assetId, book]));
  const positions = new Map<string, PositionAccumulator>();

  for (const item of input.trades) {
    const trade = asRecord(item);
    const marketId = stringValue(trade.market) || input.market?.conditionId || "";
    const assetId = stringValue(trade.asset_id ?? trade.assetId);
    const side = userTradeSide(trade, assetId);
    const size = userTradeSize(trade, assetId);
    const price = numberValue(trade.price);

    if (!marketId || !assetId || !side || size <= 0 || price <= 0 || !isCountedTradeStatus(trade.status)) {
      continue;
    }

    const accumulator = positions.get(marketId) ?? {
      marketId,
      question: input.market?.conditionId === marketId ? input.market.question : marketId,
      exposures: new Map<string, ExposureAccumulator>(),
      lastTradeMs: 0
    };
    const exposure = accumulator.exposures.get(assetId) ?? {
      tokenId: assetId,
      outcome: stringValue(trade.outcome) || outcomeName(input.market, assetId),
      shares: 0,
      costUsdc: 0,
      proceedsUsdc: 0,
      netCostUsdc: 0,
      lastTradeMs: 0
    };

    const usdc = size * price;
    if (side === "SELL") {
      exposure.shares -= size;
      exposure.proceedsUsdc += usdc;
    } else {
      exposure.shares += size;
      exposure.costUsdc += usdc;
    }

    const tradeMs = tradeTimestampMs(trade.match_time ?? trade.matchTime ?? trade.last_update);
    exposure.netCostUsdc = exposure.costUsdc - exposure.proceedsUsdc;
    exposure.lastTradeMs = Math.max(exposure.lastTradeMs, tradeMs);
    accumulator.lastTradeMs = Math.max(accumulator.lastTradeMs, tradeMs);
    accumulator.exposures.set(assetId, exposure);
    positions.set(marketId, accumulator);
  }

  return {
    positions: [...positions.values()]
      .map((position) => positionFromAccumulator(position, books))
      .filter((position) => position.exposures.length > 0)
      .sort((left, right) => Date.parse(right.lastTradeAt) - Date.parse(left.lastTradeAt))
  };
}

export function createClobLocalPortfolioExecutor(config: TradingConfig): LocalPortfolioExecutor {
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
    async listTrades(params?: TradeParams): Promise<Trade[]> {
      return (await client()).getTrades(params, true);
    },
    async listOpenOrders(params?: OpenOrderParams): Promise<OpenOrder[]> {
      return (await client()).getOpenOrders(params, true);
    }
  };
}

export function createLocalPortfolioService(config: TradingConfig, executor = createClobLocalPortfolioExecutor(config)) {
  return {
    async snapshot(options: LocalPortfolioSnapshotOptions): Promise<LocalPortfolioResponse> {
      const reason = unavailableReason(config);
      if (reason) {
        return emptyResponse(reason);
      }

      const params = options.market?.conditionId ? { market: options.market.conditionId } : undefined;
      const ledgerRecords = options.ledgerRecords ?? [];
      const [trades, openOrders] = await Promise.all([
        options.trades ? Promise.resolve(options.trades) : executor.listTrades(params),
        executor.listOpenOrders(params)
      ]);
      const combinedTrades = [
        ...trades,
        ...ledgerMatchedTrades(ledgerRecords, trades, options.market?.conditionId)
      ];
      const summary = summarizeLocalPositions({
        trades: combinedTrades,
        books: options.books,
        market: options.market
      });
      const normalizedOpenOrders = mergeLedgerOpenOrders(
        normalizeOpenOrdersPayload(openOrders),
        ledgerRecords,
        {
          market: options.market?.conditionId,
          officialTrades: trades
        }
      );

      return {
        enabled: true,
        source: "clob_local",
        positions: summary.positions,
        totalCount: summary.positions.length,
        openOrders: normalizedOpenOrders,
        lastSyncedAt: new Date().toISOString()
      };
    }
  };
}

function positionFromAccumulator(position: PositionAccumulator, books: Map<string, OrderBookSnapshot>): PositionView {
  let pnlUsdc = 0;
  let volumeUsdc = 0;
  let costBasisUsdc = 0;

  const exposures = [...position.exposures.values()]
    .map((exposure) => ({
      tokenId: exposure.tokenId,
      outcome: exposure.outcome,
      shares: roundValue(exposure.shares),
      costUsdc: roundValue(exposure.costUsdc),
      proceedsUsdc: roundValue(exposure.proceedsUsdc),
      netCostUsdc: roundValue(exposure.netCostUsdc)
    }))
    .filter((exposure) => Math.abs(exposure.shares) > 0.000001 || exposure.costUsdc > 0 || exposure.proceedsUsdc > 0);

  for (const exposure of exposures) {
    const markPrice = books.get(exposure.tokenId)?.bestBid ?? books.get(exposure.tokenId)?.lastTrade?.price ?? null;
    const markedValue = markPrice === null ? 0 : exposure.shares * markPrice;
    pnlUsdc += markedValue + exposure.proceedsUsdc - exposure.costUsdc;
    volumeUsdc += exposure.costUsdc + exposure.proceedsUsdc;
    costBasisUsdc += Math.max(0, exposure.costUsdc);
  }

  return {
    marketId: position.marketId,
    question: position.question,
    tags: ["local"],
    pnlUsdc: roundValue(pnlUsdc),
    roiPct: costBasisUsdc > 0 ? roundValue((pnlUsdc / costBasisUsdc) * 100) : 0,
    volumeUsdc: roundValue(volumeUsdc),
    lastTradeAt: position.lastTradeMs > 0 ? new Date(position.lastTradeMs).toISOString() : new Date(0).toISOString(),
    exposures
  };
}

function unavailableReason(config: TradingConfig): LocalPortfolioResponse["reason"] | null {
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

function emptyResponse(reason: LocalPortfolioResponse["reason"]): LocalPortfolioResponse {
  return {
    enabled: false,
    source: "clob_local",
    reason,
    positions: [],
    totalCount: 0,
    openOrders: [],
    lastSyncedAt: new Date().toISOString()
  };
}

function outcomeName(market: LocalPortfolioMarket | undefined, assetId: string): string {
  return market?.outcomes.find((outcome) => outcome.assetId === assetId)?.name ?? "";
}

function userTradeSide(trade: Record<string, unknown>, assetId: string): string {
  if (stringValue(trade.trader_side).toUpperCase() !== "MAKER") {
    return stringValue(trade.side).toUpperCase();
  }

  return makerOrdersForAsset(trade, assetId)
    .map((order) => stringValue(order.side).toUpperCase())
    .find((side) => side === "BUY" || side === "SELL") ?? "";
}

function userTradeSize(trade: Record<string, unknown>, assetId: string): number {
  if (stringValue(trade.trader_side).toUpperCase() !== "MAKER") {
    return numberValue(trade.size);
  }

  const makerSize = makerOrdersForAsset(trade, assetId)
    .map((order) => numberValue(order.matched_amount ?? order.size))
    .reduce((sum, size) => sum + size, 0);
  return makerSize > 0 ? makerSize : numberValue(trade.size);
}

function makerOrdersForAsset(trade: Record<string, unknown>, assetId: string): Record<string, unknown>[] {
  const orders = Array.isArray(trade.maker_orders) ? trade.maker_orders : [];
  return orders
    .map(asRecord)
    .filter((order) => stringValue(order.asset_id ?? order.assetId) === assetId);
}

function isCountedTradeStatus(value: unknown): boolean {
  const status = stringValue(value).toUpperCase();
  return status.includes("CONFIRMED") || status.includes("MATCHED");
}

function tradeTimestampMs(value: unknown): number {
  const text = stringValue(value);
  const parsed = Number(text);
  if (Number.isFinite(parsed)) {
    return parsed < 10_000_000_000 ? parsed * 1000 : parsed;
  }

  const dateMs = Date.parse(text);
  return Number.isFinite(dateMs) ? dateMs : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundValue(value: number): number {
  return Math.round(value * 100_000_000) / 100_000_000;
}

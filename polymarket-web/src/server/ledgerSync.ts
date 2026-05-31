import type { OpenOrderView } from "./openOrders.js";
import type { TradeLedgerRecord } from "./tradeLedger.js";

export interface LedgerSyncFilter {
  market?: string;
  assetId?: string;
  officialTrades?: unknown[];
  nowMs?: number;
  ttlMs?: number;
}

const defaultLiveFallbackTtlMs = 120_000;

export function ledgerMatchedTrades(
  records: TradeLedgerRecord[],
  officialTrades: unknown[],
  market?: string
): unknown[] {
  const officialOrderIds = orderIdsFromTrades(officialTrades);

  return records
    .filter((record) => recordMatchesMarket(record, market))
    .filter(isMatchedRecord)
    .filter((record) => record.exchangeOrderId && !officialOrderIds.has(record.exchangeOrderId))
    .map(recordToSyntheticTrade);
}

export function mergeLedgerOpenOrders(
  officialOrders: OpenOrderView[],
  records: TradeLedgerRecord[],
  filter: LedgerSyncFilter = {}
): OpenOrderView[] {
  const officialOrderIds = new Set(officialOrders.map((order) => order.id).filter(Boolean));
  const tradeOrderIds = orderIdsFromTrades(filter.officialTrades ?? []);
  const nowMs = filter.nowMs ?? Date.now();
  const ttlMs = filter.ttlMs ?? defaultLiveFallbackTtlMs;

  const localOrders = records
    .filter((record) => recordMatchesMarket(record, filter.market))
    .filter((record) => !filter.assetId || record.assetId === filter.assetId)
    .filter((record) => record.orderKind === "limit")
    .filter(isLiveRecord)
    .filter((record) => record.exchangeOrderId && !officialOrderIds.has(record.exchangeOrderId))
    .filter((record) => record.exchangeOrderId && !tradeOrderIds.has(record.exchangeOrderId))
    .filter((record) => {
      const submittedMs = Date.parse(record.submittedAt);
      return Number.isFinite(submittedMs) && nowMs - submittedMs <= ttlMs;
    })
    .map(recordToOpenOrder);

  return [...officialOrders, ...localOrders].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

function recordToSyntheticTrade(record: TradeLedgerRecord): Record<string, unknown> {
  const price = inferredFillPrice(record);
  return {
    id: `local:${record.localId}`,
    taker_order_id: record.exchangeOrderId,
    market: record.marketId,
    asset_id: record.assetId,
    outcome: record.outcome,
    side: record.side,
    size: String(inferredFillShares(record)),
    price: String(price),
    status: "LOCAL_MATCHED",
    match_time: record.submittedAt,
    last_update: record.submittedAt,
    trader_side: "TAKER",
    maker_orders: []
  };
}

function recordToOpenOrder(record: TradeLedgerRecord): OpenOrderView {
  return {
    id: record.exchangeOrderId,
    status: "LOCAL_SYNC",
    market: record.marketId,
    assetId: record.assetId,
    outcome: record.outcome,
    side: record.side,
    price: record.price,
    originalSize: record.size,
    matchedSize: 0,
    remainingSize: record.size,
    createdAt: record.submittedAt,
    orderType: record.orderType
  };
}

function inferredFillShares(record: TradeLedgerRecord): number {
  const response = asRecord(record.response);
  const takingAmount = numberValue(response.takingAmount);

  if (record.side === "BUY") {
    if (takingAmount > 0) {
      return takingAmount;
    }
    return record.orderKind === "market" && record.price > 0 ? record.size / record.price : record.size;
  }

  return record.size;
}

function inferredFillPrice(record: TradeLedgerRecord): number {
  const response = asRecord(record.response);
  const takingAmount = numberValue(response.takingAmount);
  const makingAmount = numberValue(response.makingAmount);

  if (takingAmount > 0 && makingAmount > 0) {
    const candidate = record.side === "BUY" ? makingAmount / takingAmount : takingAmount / makingAmount;
    if (candidate > 0 && candidate < 1) {
      return candidate;
    }
  }

  return record.price;
}

function isMatchedRecord(record: TradeLedgerRecord): boolean {
  const response = asRecord(record.response);
  const status = `${record.exchangeStatus} ${stringValue(response.status)}`.toUpperCase();
  return status.includes("MATCHED") || record.exchangeTradeIds.length > 0;
}

function isLiveRecord(record: TradeLedgerRecord): boolean {
  const response = asRecord(record.response);
  const status = `${record.exchangeStatus} ${stringValue(response.status)}`.toUpperCase();
  return status.includes("LIVE") && !status.includes("MATCHED");
}

function recordMatchesMarket(record: TradeLedgerRecord, market?: string): boolean {
  return !market || record.marketId === market;
}

function orderIdsFromTrades(trades: unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const item of trades) {
    const trade = asRecord(item);
    addIfPresent(ids, trade.taker_order_id ?? trade.takerOrderId);

    const makerOrders = Array.isArray(trade.maker_orders) ? trade.maker_orders : [];
    for (const makerOrder of makerOrders) {
      const order = asRecord(makerOrder);
      addIfPresent(ids, order.order_id ?? order.orderId);
    }
  }
  return ids;
}

function addIfPresent(values: Set<string>, value: unknown): void {
  const text = stringValue(value);
  if (text) {
    values.add(text);
  }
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

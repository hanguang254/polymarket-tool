import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { TradeResult } from "./trading.js";

export interface TradeLedgerRecord extends TradeResult {
  localId: string;
  exchangeOrderId: string;
  exchangeTradeIds: string[];
  exchangeStatus: string;
  recordedAt: string;
}

export interface TradeLedger {
  append(result: TradeResult): Promise<TradeLedgerRecord>;
  list(): Promise<TradeLedgerRecord[]>;
  replace(records: TradeLedgerRecord[]): Promise<void>;
}

export function tradeResultToLedgerRecord(result: TradeResult, localId: string = randomUUID()): TradeLedgerRecord {
  const response = asRecord(result.response);
  const tradeIds = response.tradeIDs ?? response.tradeIds ?? response.trade_ids;

  return {
    ...result,
    localId,
    exchangeOrderId: stringValue(response.orderID ?? response.orderId ?? response.order_id),
    exchangeTradeIds: Array.isArray(tradeIds) ? tradeIds.map(String).filter(Boolean) : [],
    exchangeStatus: stringValue(response.status),
    recordedAt: new Date().toISOString()
  };
}

export class JsonTradeLedger implements TradeLedger {
  private pending = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async append(result: TradeResult): Promise<TradeLedgerRecord> {
    const record = tradeResultToLedgerRecord(result);
    this.pending = this.pending.then(async () => {
      const records = await this.readRecords();
      records.unshift(record);
      await this.writeRecords(records.slice(0, 500));
    });
    await this.pending;
    return record;
  }

  async list(): Promise<TradeLedgerRecord[]> {
    await this.pending;
    return this.readRecords();
  }

  async replace(records: TradeLedgerRecord[]): Promise<void> {
    this.pending = this.pending.then(async () => {
      await this.writeRecords(records.slice(0, 500));
    });
    await this.pending;
  }

  private async readRecords(): Promise<TradeLedgerRecord[]> {
    try {
      const content = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(content) as unknown;
      return Array.isArray(parsed) ? parsed.flatMap(normalizeRecord) : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
  }

  private async writeRecords(records: TradeLedgerRecord[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(records, null, 2)}\n`, "utf8");
  }
}

function normalizeRecord(input: unknown): TradeLedgerRecord[] {
  const record = asRecord(input);
  if (!record.localId || !record.assetId || !record.submittedAt) {
    return [];
  }

  return [
    {
      ...(record as unknown as TradeResult),
      localId: stringValue(record.localId),
      exchangeOrderId: stringValue(record.exchangeOrderId),
      exchangeTradeIds: Array.isArray(record.exchangeTradeIds) ? record.exchangeTradeIds.map(String) : [],
      exchangeStatus: stringValue(record.exchangeStatus),
      recordedAt: stringValue(record.recordedAt)
    }
  ];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

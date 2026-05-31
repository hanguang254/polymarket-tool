export interface TradeReceiptRow {
  label: string;
  value: string;
  tone?: "mono" | "good" | "bad";
}

export interface TradeReceipt {
  variant: "empty" | "success" | "error" | "info";
  title: string;
  badge?: string;
  rows: TradeReceiptRow[];
  raw?: string;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  return null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function rawJson(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function shortId(value: unknown, left = 8, right = 6): string {
  const text = stringValue(value);
  if (!text) {
    return "-";
  }
  if (text.length <= left + right + 3) {
    return text;
  }
  return `${text.slice(0, left)}...${text.slice(-right)}`;
}

function addRow(rows: TradeReceiptRow[], label: string, value: unknown, tone?: TradeReceiptRow["tone"]): void {
  const text = stringValue(value);
  if (text) {
    rows.push({ label, value: text, ...(tone ? { tone } : {}) });
  }
}

function addNumberRow(rows: TradeReceiptRow[], label: string, value: unknown, digits?: number): void {
  const number = numberValue(value);
  if (number !== null) {
    rows.push({ label, value: digits === undefined ? String(number) : number.toFixed(digits) });
  }
}

function arraySummary(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  return value.map((item) => shortId(item)).join(", ");
}

export function formatTradeReceipt(input: unknown): TradeReceipt {
  if (input === null || input === undefined || input === "") {
    return {
      variant: "empty",
      title: "No trade submitted",
      rows: []
    };
  }

  if (typeof input === "string") {
    return {
      variant: "error",
      title: "Trade failed",
      badge: "error",
      rows: [{ label: "Error", value: input }],
      raw: input
    };
  }

  if (!isRecord(input)) {
    return {
      variant: "info",
      title: "Trade response",
      rows: [{ label: "Value", value: String(input) }],
      raw: rawJson(input)
    };
  }

  const response = isRecord(input.response) ? input.response : {};
  const rows: TradeReceiptRow[] = [];
  const side = stringValue(input.side);
  const outcome = stringValue(input.outcome);
  const orderKind = stringValue(input.orderKind);
  const orderType = stringValue(input.orderType);
  const clobStatus = stringValue(response.status);
  const errorMsg = stringValue(response.errorMsg) || stringValue(input.error);
  const success = typeof response.success === "boolean" ? response.success : undefined;

  addRow(rows, "Status", input.status);
  if (clobStatus) {
    rows.push({ label: "CLOB", value: clobStatus, tone: success === false ? "bad" : "good" });
  }
  addRow(rows, "Order", shortId(response.orderID), "mono");
  if (orderKind || orderType) {
    rows.push({ label: "Type", value: [orderKind, orderType].filter(Boolean).join(" / ") });
  }
  addNumberRow(rows, "Price", input.price, 3);
  addNumberRow(rows, "Size", input.size);
  addRow(rows, "Asset", shortId(input.assetId), "mono");
  addRow(rows, "Taking", response.takingAmount);
  addRow(rows, "Making", response.makingAmount);
  addRow(rows, "Tx", arraySummary(response.transactionsHashes), "mono");
  addRow(rows, "Trades", arraySummary(response.tradeIDs), "mono");
  addRow(rows, "Submitted", input.submittedAt);
  if (errorMsg) {
    rows.unshift({ label: "Error", value: errorMsg, tone: "bad" });
  }

  return {
    variant: errorMsg || success === false ? "error" : success || input.status === "submitted" ? "success" : "info",
    title: side && outcome ? `${side} ${outcome}` : stringValue(input.ok) === "true" ? "Order action" : "Trade response",
    badge: clobStatus || stringValue(input.status) || (stringValue(input.ok) === "true" ? "ok" : undefined),
    rows,
    raw: rawJson(input)
  };
}

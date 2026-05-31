import WebSocket from "ws";

export interface BinanceTrade {
  stream: string;
  symbol: string;
  price: number;
  quantity: number;
  eventTimeMs: number;
  tradeTimeMs: number;
}

export interface BinanceBookTicker {
  stream: string;
  symbol: string;
  bidPrice: number;
  bidQuantity: number;
  askPrice: number;
  askQuantity: number;
}

export interface ChainlinkPrice {
  symbol: string;
  price: number;
  feedTimeMs: number;
  serverTimeMs: number;
}

export interface PriceFeedRow {
  symbol: string;
  binanceTradePrice: number | null;
  binanceTradeLagMs: number | null;
  binanceMidPrice: number | null;
  binanceMidAgeMs: number | null;
  binanceBidPrice: number | null;
  binanceBidQuantity: number | null;
  binanceAskPrice: number | null;
  binanceAskQuantity: number | null;
  chainlinkPrice: number | null;
  chainlinkLagMs: number | null;
  chainlinkRelayLagMs: number | null;
  diffMidPct: number | null;
  updatedAt: number;
}

interface Quote {
  price: number;
  lagMs: number;
  updatedAt: number;
  relayLagMs?: number;
  bidPrice?: number;
  bidQuantity?: number;
  askPrice?: number;
  askQuantity?: number;
}

interface PriceFeedInternalRow {
  symbol: string;
  binanceTrade?: Quote;
  binanceBook?: Quote;
  chainlink?: Quote;
}

export interface PriceFeedConfig {
  binanceWsUrl: string;
  binanceTradeStreams: string[];
  binanceBookStreams: string[];
  chainlinkWsUrl: string;
  chainlinkSymbols: string[];
  broadcastMs: number;
}

export const defaultPriceFeedConfig: PriceFeedConfig = {
  binanceWsUrl: "wss://stream.binance.com:9443",
  binanceTradeStreams: [
    "btcusdt@trade",
    "ethusdt@trade",
    "solusdt@trade",
    "bnbusdt@trade",
    "xrpusdt@trade",
    "dogeusdt@trade"
  ],
  binanceBookStreams: [
    "btcusdt@bookTicker",
    "ethusdt@bookTicker",
    "solusdt@bookTicker",
    "bnbusdt@bookTicker",
    "xrpusdt@bookTicker",
    "dogeusdt@bookTicker"
  ],
  chainlinkWsUrl: "wss://ws-live-data.polymarket.com",
  chainlinkSymbols: ["btc/usd", "eth/usd", "sol/usd", "bnb/usd", "xrp/usd", "doge/usd"],
  broadcastMs: 50
};

function normalizeBinanceStream(stream: string): string {
  const trimmed = stream.trim();
  const [symbol, suffix = ""] = trimmed.split("@");
  if (!symbol || !suffix) {
    return trimmed.toLowerCase();
  }

  const normalizedSuffix = suffix.toLowerCase() === "bookticker" ? "bookTicker" : suffix.toLowerCase();
  return `${symbol.toLowerCase()}@${normalizedSuffix}`;
}

function baseFromBinance(symbol: string): string {
  return symbol.replace(/USDT$/i, "").toUpperCase();
}

function baseFromChainlink(symbol: string): string {
  return symbol.split("/")[0]?.toUpperCase() ?? symbol.toUpperCase();
}

function numberField(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid ${label}: ${String(value)}`);
  }
  return parsed;
}

export function buildBinanceCombinedUrl(wsUrl: string, streams: string[]): string {
  return `${wsUrl.replace(/\/$/, "")}/stream?streams=${streams.map(normalizeBinanceStream).join("/")}`;
}

export function buildChainlinkSubscribeMessage(): string {
  return JSON.stringify({
    action: "subscribe",
    subscriptions: [
      {
        topic: "crypto_prices_chainlink",
        type: "*",
        filters: ""
      }
    ]
  });
}

export function parseBinanceTrade(input: string): BinanceTrade {
  const payload = JSON.parse(input) as { stream: string; data: Record<string, unknown> };
  if (payload.data.e !== "trade") {
    throw new Error(`Expected Binance trade, got ${String(payload.data.e)}`);
  }

  return {
    stream: payload.stream,
    symbol: String(payload.data.s),
    price: numberField(payload.data.p, "trade price"),
    quantity: numberField(payload.data.q, "trade quantity"),
    eventTimeMs: numberField(payload.data.E, "event time"),
    tradeTimeMs: numberField(payload.data.T, "trade time")
  };
}

export function parseBinanceBookTicker(input: string): BinanceBookTicker {
  const payload = JSON.parse(input) as { stream: string; data: Record<string, unknown> };
  return {
    stream: payload.stream,
    symbol: String(payload.data.s),
    bidPrice: numberField(payload.data.b, "bid price"),
    bidQuantity: numberField(payload.data.B, "bid quantity"),
    askPrice: numberField(payload.data.a, "ask price"),
    askQuantity: numberField(payload.data.A, "ask quantity")
  };
}

export function parseChainlinkPrice(input: string): ChainlinkPrice {
  const payload = JSON.parse(input) as {
    topic: string;
    type?: string;
    message_type?: string;
    timestamp: unknown;
    payload: { symbol: string; value: unknown; timestamp: unknown };
  };
  const messageType = payload.type ?? payload.message_type;

  if (payload.topic !== "crypto_prices_chainlink" || messageType !== "update") {
    throw new Error(`Expected Chainlink crypto price update, got ${payload.topic}/${String(messageType)}`);
  }

  return {
    symbol: payload.payload.symbol,
    price: numberField(payload.payload.value, "Chainlink price"),
    feedTimeMs: numberField(payload.payload.timestamp, "Chainlink feed time"),
    serverTimeMs: numberField(payload.timestamp, "Chainlink server time")
  };
}

export class PriceFeedState {
  private readonly rows: PriceFeedInternalRow[];

  constructor(symbols: string[]) {
    this.rows = symbols.map((symbol) => ({ symbol: symbol.toUpperCase() }));
  }

  applyBinanceTrade(trade: BinanceTrade, receivedAt: number): void {
    const row = this.findRow(baseFromBinance(trade.symbol));
    if (!row) {
      return;
    }

    row.binanceTrade = {
      price: trade.price,
      lagMs: Math.max(0, receivedAt - trade.eventTimeMs),
      updatedAt: receivedAt
    };
  }

  applyBinanceBook(book: BinanceBookTicker, receivedAt: number): void {
    const row = this.findRow(baseFromBinance(book.symbol));
    if (!row) {
      return;
    }

    row.binanceBook = {
      price: (book.bidPrice + book.askPrice) / 2,
      lagMs: 0,
      updatedAt: receivedAt,
      bidPrice: book.bidPrice,
      bidQuantity: book.bidQuantity,
      askPrice: book.askPrice,
      askQuantity: book.askQuantity
    };
  }

  applyChainlink(price: ChainlinkPrice, receivedAt: number): void {
    const row = this.findRow(baseFromChainlink(price.symbol));
    if (!row) {
      return;
    }

    row.chainlink = {
      price: price.price,
      lagMs: Math.max(0, receivedAt - price.feedTimeMs),
      relayLagMs: Math.max(0, price.serverTimeMs - price.feedTimeMs),
      updatedAt: receivedAt
    };
  }

  snapshot(now: number): PriceFeedRow[] {
    return this.rows.map((row) => {
      const mid = row.binanceBook?.price ?? null;
      const trade = row.binanceTrade?.price ?? null;
      const chainlink = row.chainlink?.price ?? null;
      return {
        symbol: row.symbol,
        binanceTradePrice: trade,
        binanceTradeLagMs: row.binanceTrade?.lagMs ?? null,
        binanceMidPrice: mid,
        binanceMidAgeMs: row.binanceBook ? Math.max(0, now - row.binanceBook.updatedAt) : null,
        binanceBidPrice: row.binanceBook?.bidPrice ?? null,
        binanceBidQuantity: row.binanceBook?.bidQuantity ?? null,
        binanceAskPrice: row.binanceBook?.askPrice ?? null,
        binanceAskQuantity: row.binanceBook?.askQuantity ?? null,
        chainlinkPrice: chainlink,
        chainlinkLagMs: row.chainlink?.lagMs ?? null,
        chainlinkRelayLagMs: row.chainlink?.relayLagMs ?? null,
        diffMidPct: trade !== null && chainlink !== null && trade !== 0 ? ((chainlink - trade) / trade) * 100 : null,
        updatedAt: Math.max(row.binanceTrade?.updatedAt ?? 0, row.binanceBook?.updatedAt ?? 0, row.chainlink?.updatedAt ?? 0)
      };
    });
  }

  private findRow(symbol: string): PriceFeedInternalRow | undefined {
    return this.rows.find((row) => row.symbol === symbol);
  }
}

type PriceBroadcast = (event: { type: "price_rows" | "price_status"; rows?: PriceFeedRow[]; message?: string; receivedAt: number }) => void;

export class PriceFeedBridge {
  private readonly state = new PriceFeedState(["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"]);
  private binance?: WebSocket;
  private chainlink?: WebSocket;
  private binanceReconnect?: NodeJS.Timeout;
  private chainlinkReconnect?: NodeJS.Timeout;
  private chainlinkPing?: NodeJS.Timeout;
  private broadcastTimer?: NodeJS.Timeout;

  constructor(
    private readonly config: PriceFeedConfig,
    private readonly broadcast: PriceBroadcast
  ) {}

  start(): void {
    this.connectBinance();
    this.connectChainlink();
    this.broadcastTimer = setInterval(() => {
      this.broadcast({ type: "price_rows", rows: this.state.snapshot(Date.now()), receivedAt: Date.now() });
    }, this.config.broadcastMs);
  }

  snapshot(): PriceFeedRow[] {
    return this.state.snapshot(Date.now());
  }

  close(): void {
    this.clearTimer(this.binanceReconnect);
    this.clearTimer(this.chainlinkReconnect);
    this.clearTimer(this.chainlinkPing);
    this.clearTimer(this.broadcastTimer);
    this.binance?.close();
    this.chainlink?.close();
  }

  private connectBinance(): void {
    const url = buildBinanceCombinedUrl(this.config.binanceWsUrl, [
      ...this.config.binanceTradeStreams,
      ...this.config.binanceBookStreams
    ]);
    this.binance = new WebSocket(url);

    this.binance.on("open", () => {
      this.broadcast({ type: "price_status", message: "Binance price stream connected", receivedAt: Date.now() });
    });
    this.binance.on("message", (raw) => {
      const receivedAt = Date.now();
      const text = raw.toString();
      try {
        const parsed = JSON.parse(text) as { data?: { e?: string }; stream?: string };
        if (parsed.data?.e === "trade") {
          this.state.applyBinanceTrade(parseBinanceTrade(text), receivedAt);
        } else if (parsed.stream?.toLowerCase().includes("@bookticker")) {
          this.state.applyBinanceBook(parseBinanceBookTicker(text), receivedAt);
        }
      } catch (error) {
        this.broadcast({
          type: "price_status",
          message: error instanceof Error ? error.message : "Failed to parse Binance price message",
          receivedAt
        });
      }
    });
    this.binance.on("close", () => {
      this.broadcast({ type: "price_status", message: "Binance price stream closed", receivedAt: Date.now() });
      this.binanceReconnect = setTimeout(() => this.connectBinance(), 1_000);
    });
    this.binance.on("error", (error) => {
      this.broadcast({ type: "price_status", message: error.message, receivedAt: Date.now() });
    });
  }

  private connectChainlink(): void {
    this.chainlink = new WebSocket(this.config.chainlinkWsUrl);

    this.chainlink.on("open", () => {
      this.chainlink?.send(buildChainlinkSubscribeMessage());
      this.chainlinkPing = setInterval(() => {
        if (this.chainlink?.readyState === WebSocket.OPEN) {
          this.chainlink.send("PING");
        }
      }, 5_000);
      this.broadcast({ type: "price_status", message: "Chainlink RTDS connected", receivedAt: Date.now() });
    });
    this.chainlink.on("message", (raw) => {
      const receivedAt = Date.now();
      const text = raw.toString();
      if (text === "PONG" || text === "PING") {
        return;
      }

      try {
        this.state.applyChainlink(parseChainlinkPrice(text), receivedAt);
      } catch (error) {
        this.broadcast({
          type: "price_status",
          message: error instanceof Error ? error.message : "Failed to parse Chainlink price message",
          receivedAt
        });
      }
    });
    this.chainlink.on("close", () => {
      this.clearTimer(this.chainlinkPing);
      this.broadcast({ type: "price_status", message: "Chainlink RTDS closed", receivedAt: Date.now() });
      this.chainlinkReconnect = setTimeout(() => this.connectChainlink(), 1_000);
    });
    this.chainlink.on("error", (error) => {
      this.broadcast({ type: "price_status", message: error.message, receivedAt: Date.now() });
    });
  }

  private clearTimer(timer: NodeJS.Timeout | undefined): void {
    if (timer) {
      clearTimeout(timer);
      clearInterval(timer);
    }
  }
}

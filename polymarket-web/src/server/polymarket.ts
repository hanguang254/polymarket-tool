import WebSocket from "ws";
import { OrderBookStore, type BookSnapshotPayload, type MarketWsMessage, type OrderBookSnapshot } from "./orderbook.js";

export interface MarketOutcome {
  name: string;
  assetId: string;
}

export interface PolymarketMarket {
  id: string;
  slug: string;
  eventSlug?: string;
  question: string;
  conditionId: string;
  outcomes: MarketOutcome[];
  tickSize: string;
  negRisk: boolean;
  active: boolean;
  closed: boolean;
  endDate?: string;
  image?: string;
  icon?: string;
}

export type UpDownInterval = "5m" | "15m" | "1h" | "4h" | "24h" | "1d";
export const upDownIntervals = ["5m", "15m", "1h", "4h", "24h", "1d"] as const;

export interface GammaEventLike {
  slug?: string;
  endDate?: string;
  active?: boolean;
  closed?: boolean;
}

export interface BridgeEvent {
  type: "status" | "market_loaded" | "book_update" | "raw" | "rollover_status";
  message?: string;
  wsStatus?: "connecting" | "connected" | "closed" | "error";
  market?: PolymarketMarket;
  books?: OrderBookSnapshot[];
  nextSlug?: string | null;
  rollAt?: number | null;
  raw?: unknown;
  receivedAt: number;
}

type Broadcaster = (event: BridgeEvent) => void;

function parseMaybeJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return [];
    }

    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map(String);
      }
    } catch {
      return trimmed.split(",").map((part) => part.trim()).filter(Boolean);
    }
  }

  return [];
}

function stringField(payload: Record<string, unknown>, key: string, fallback = ""): string {
  const value = payload[key];
  return value === undefined || value === null ? fallback : String(value);
}

function booleanField(payload: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = payload[key];
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return ["1", "true", "yes"].includes(value.toLowerCase());
  }
  return fallback;
}

function tickSizeFromPayload(payload: Record<string, unknown>): string {
  const value = payload.orderPriceMinTickSize ?? payload.order_price_min_tick_size ?? "0.01";
  return String(value || "0.01");
}

function firstEvent(payload: Record<string, unknown>): Record<string, unknown> {
  const events = payload.events;
  if (Array.isArray(events) && events[0] && typeof events[0] === "object") {
    return events[0] as Record<string, unknown>;
  }
  return {};
}

function intervalSecondsFromSlug(slug: string): number | null {
  if (/(^|-)5m(-|$)/.test(slug)) {
    return 300;
  }
  if (/(^|-)15m(-|$)/.test(slug)) {
    return 900;
  }
  if (/(^|-)1h(-|$)|(^|-)hourly(-|$)/.test(slug)) {
    return 3_600;
  }
  if (/(^|-)4h(-|$)/.test(slug)) {
    return 14_400;
  }
  if (/(^|-)24h(-|$)|(^|-)1d(-|$)|(^|-)daily(-|$)/.test(slug)) {
    return 86_400;
  }
  return null;
}

function intervalSeconds(interval: string): number | null {
  return intervalSecondsFromSlug(`x-${interval}-0`);
}

export function isUpDownInterval(value: string): value is UpDownInterval {
  return (upDownIntervals as readonly string[]).includes(value);
}

function eventTimestamp(slug: string): number | null {
  const match = slug.match(/-(\d{10})$/);
  return match ? Number(match[1]) : null;
}

function normalizeEventsPayload(payload: unknown): GammaEventLike[] {
  if (Array.isArray(payload)) {
    return payload as GammaEventLike[];
  }
  if (payload && typeof payload === "object" && Array.isArray((payload as { value?: unknown }).value)) {
    return (payload as { value: GammaEventLike[] }).value;
  }
  return [];
}

export function computeCurrentUpDownSlug(symbol: string, interval: UpDownInterval, nowMs = Date.now()): string {
  const seconds = intervalSeconds(interval);
  if (!seconds) {
    throw new Error(`Unsupported interval ${interval}`);
  }

  const startSeconds = Math.floor(Math.floor(nowMs / 1_000) / seconds) * seconds;
  return `${symbol.trim().toLowerCase()}-updown-${interval}-${startSeconds}`;
}

export function currentUpDownCandidateSlugs(symbol: string, interval: UpDownInterval, nowMs = Date.now()): string[] {
  const seconds = intervalSeconds(interval);
  if (!seconds) {
    throw new Error(`Unsupported interval ${interval}`);
  }

  const startSeconds = Math.floor(Math.floor(nowMs / 1_000) / seconds) * seconds;
  const prefix = `${symbol.trim().toLowerCase()}-updown-${interval}`;
  return [startSeconds, startSeconds - seconds, startSeconds + seconds].map((timestamp) => `${prefix}-${timestamp}`);
}

export function selectLatestUpDownEvent(
  events: GammaEventLike[],
  symbol: string,
  interval: UpDownInterval,
  nowMs = Date.now()
): GammaEventLike | null {
  const slugPattern = new RegExp(`^${symbol.trim().toLowerCase()}-updown-${interval}-(\\d{10})$`);
  const matching = events
    .filter((event) => typeof event.slug === "string" && slugPattern.test(event.slug))
    .filter((event) => event.active !== false && event.closed !== true);

  if (!matching.length) {
    return null;
  }

  const future = matching
    .filter((event) => {
      const endMs = event.endDate ? Date.parse(event.endDate) : Number.NaN;
      return Number.isFinite(endMs) && endMs >= nowMs;
    })
    .sort((a, b) => Date.parse(a.endDate ?? "") - Date.parse(b.endDate ?? ""));

  if (future[0]) {
    return future[0];
  }

  return matching.sort((a, b) => (eventTimestamp(b.slug ?? "") ?? 0) - (eventTimestamp(a.slug ?? "") ?? 0))[0] ?? null;
}

export function computeNextRolloverSlug(slug: string): string | null {
  const match = slug.match(/^(.*-)(\d{10})$/);
  if (!match) {
    return null;
  }

  const intervalSeconds = intervalSecondsFromSlug(slug);
  if (!intervalSeconds) {
    return null;
  }

  return `${match[1]}${Number(match[2]) + intervalSeconds}`;
}

export function rolloverTimeMsForMarket(market: PolymarketMarket): number | null {
  const endDateMs = market.endDate ? Date.parse(market.endDate) : Number.NaN;
  if (Number.isFinite(endDateMs)) {
    return endDateMs + 1_000;
  }

  const slug = market.eventSlug || market.slug;
  const match = slug.match(/-(\d{10})$/);
  const intervalSeconds = intervalSecondsFromSlug(slug);
  if (!match || !intervalSeconds) {
    return null;
  }

  return (Number(match[1]) + intervalSeconds) * 1_000 + 1_000;
}

export function normalizeMarketPayload(
  payload: unknown,
  context: { eventSlug?: string; endDate?: string } = {}
): PolymarketMarket {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid market payload from Gamma API.");
  }

  const record = payload as Record<string, unknown>;
  const event = firstEvent(record);
  const tokenIds = parseMaybeJsonArray(record.clobTokenIds ?? record.clob_token_ids);
  const outcomeNames = parseMaybeJsonArray(record.outcomes).length
    ? parseMaybeJsonArray(record.outcomes)
    : ["Up", "Down"];

  if (tokenIds.length < 2) {
    throw new Error("Market does not expose at least two CLOB token IDs.");
  }

  const outcomes = tokenIds.map((assetId, index) => ({
    assetId,
    name: outcomeNames[index] || (index === 0 ? "Up" : "Down")
  }));

  return {
    id: stringField(record, "id"),
    slug: stringField(record, "slug"),
    eventSlug: context.eventSlug || stringField(record, "eventSlug", stringField(event, "slug")) || undefined,
    question: stringField(record, "question", stringField(record, "title", "Polymarket Market")),
    conditionId: stringField(record, "conditionId", stringField(record, "condition_id")),
    outcomes,
    tickSize: tickSizeFromPayload(record),
    negRisk: booleanField(record, "negRisk", booleanField(record, "neg_risk", false)),
    active: booleanField(record, "active", true),
    closed: booleanField(record, "closed", false),
    endDate:
      context.endDate ||
      stringField(record, "endDate", stringField(record, "endDateIso", stringField(event, "endDate"))) ||
      undefined,
    image: stringField(record, "image") || undefined,
    icon: stringField(record, "icon") || undefined
  };
}

export async function fetchMarketBySlug(gammaHost: string, slug: string): Promise<PolymarketMarket> {
  const safeSlug = encodeURIComponent(slug.trim());
  const direct = await fetch(`${gammaHost.replace(/\/$/, "")}/markets/slug/${safeSlug}`);

  if (direct.ok) {
    return normalizeMarketPayload(await direct.json());
  }

  const event = await fetch(`${gammaHost.replace(/\/$/, "")}/events/slug/${safeSlug}`);
  if (!event.ok) {
    throw new Error(`Cannot find Polymarket market or event slug "${slug}".`);
  }

  const eventPayload = (await event.json()) as Record<string, unknown>;
  const markets = Array.isArray(eventPayload.markets) ? eventPayload.markets : [];
  const market = markets.find((item) => {
    if (!item || typeof item !== "object") {
      return false;
    }
    const record = item as Record<string, unknown>;
    return booleanField(record, "enableOrderBook", true) && parseMaybeJsonArray(record.clobTokenIds).length >= 2;
  });

  if (!market) {
    throw new Error(`Event "${slug}" has no order-book-enabled market with CLOB token IDs.`);
  }

  return normalizeMarketPayload(market, {
    eventSlug: stringField(eventPayload, "slug", slug),
    endDate: stringField(eventPayload, "endDate")
  });
}

export async function fetchLatestUpDownMarket(
  gammaHost: string,
  symbol: string,
  interval: UpDownInterval
): Promise<PolymarketMarket> {
  for (const slug of currentUpDownCandidateSlugs(symbol, interval)) {
    try {
      return await fetchMarketBySlug(gammaHost, slug);
    } catch {
      // Gamma occasionally exposes a new 5m market a few seconds late; try adjacent intervals before falling back.
    }
  }

  const host = gammaHost.replace(/\/$/, "");
  const response = await fetch(`${host}/events?limit=300&active=true&closed=false&order=startDate&ascending=false`);

  if (response.ok) {
    const event = selectLatestUpDownEvent(normalizeEventsPayload(await response.json()), symbol, interval);
    if (event?.slug) {
      return fetchMarketBySlug(gammaHost, event.slug);
    }
  }

  return fetchMarketBySlug(gammaHost, computeCurrentUpDownSlug(symbol, interval));
}

function normalizeIncoming(raw: WebSocket.RawData): unknown[] {
  const text = raw.toString();
  if (text === "PONG" || text === "PING") {
    return [];
  }

  const parsed = JSON.parse(text) as unknown;
  return Array.isArray(parsed) ? parsed : [parsed];
}

function timestampLatency(message: MarketWsMessage): number | null {
  const timestamp = Number((message as Record<string, unknown>).timestamp);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  const timestampMs = timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp;
  return Math.max(0, Date.now() - timestampMs);
}

export class MarketWsBridge {
  private socket?: WebSocket;
  private pingTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private wsStatus: "connecting" | "connected" | "closed" | "error" = "closed";
  private market?: PolymarketMarket;

  constructor(
    private readonly marketWsUrl: string,
    private readonly clobHost: string,
    private readonly store: OrderBookStore,
    private readonly broadcast: Broadcaster,
    private readonly pollMs = 1_000
  ) {}

  getCurrentMarket(): PolymarketMarket | undefined {
    return this.market;
  }

  subscribe(market: PolymarketMarket): void {
    this.market = market;
    this.clearPollTimer();
    this.closeSocket();
    this.broadcast({
      type: "market_loaded",
      market,
      wsStatus: "connecting",
      message: `Subscribed ${market.outcomes.map((outcome) => outcome.name).join(" / ")}`,
      receivedAt: Date.now()
    });
    this.connect();
    this.scheduleBookPoll(0);
  }

  close(): void {
    this.market = undefined;
    this.clearPollTimer();
    this.closeSocket();
  }

  private connect(): void {
    const market = this.market;
    if (!market) {
      return;
    }

    const socket = new WebSocket(this.marketWsUrl);
    this.socket = socket;
    this.wsStatus = "connecting";
    this.broadcast({ type: "status", wsStatus: "connecting", message: "Polymarket market WS connecting", receivedAt: Date.now() });

    socket.on("open", () => {
      socket.send(
        JSON.stringify({
          assets_ids: market.outcomes.map((outcome) => outcome.assetId),
          type: "market",
          custom_feature_enabled: true
        })
      );
      this.pingTimer = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send("PING");
        }
      }, 10_000);
      this.wsStatus = "connected";
      this.broadcast({ type: "status", wsStatus: "connected", message: "Polymarket market WS connected", receivedAt: Date.now() });
    });

    socket.on("message", (raw) => {
      try {
        for (const message of normalizeIncoming(raw)) {
          const snapshots = this.store.applyMessage(message as MarketWsMessage);
          const latency = timestampLatency(message as MarketWsMessage);
          const suffix = latency === null ? "" : `, book age ${latency}ms`;

          if (snapshots.length) {
            this.broadcast({
              type: "book_update",
              wsStatus: "connected",
              books: snapshots,
              message: `Order book update${suffix}`,
              receivedAt: Date.now()
            });
          } else {
            this.broadcast({ type: "raw", raw: message, receivedAt: Date.now() });
          }
        }
      } catch (error) {
        this.broadcast({
          type: "status",
          message: error instanceof Error ? error.message : "Failed to parse Polymarket WS message",
          receivedAt: Date.now()
        });
      }
    });

    socket.on("close", () => {
      this.clearTimers();
      this.wsStatus = "closed";
      this.broadcast({ type: "status", wsStatus: "closed", message: "Polymarket market WS closed", receivedAt: Date.now() });
      this.scheduleReconnect();
    });

    socket.on("error", (error) => {
      this.wsStatus = "error";
      this.broadcast({ type: "status", wsStatus: "error", message: error.message, receivedAt: Date.now() });
    });
  }

  private scheduleBookPoll(delay = this.pollMs): void {
    this.clearPollTimer();
    if (!this.market || this.pollMs <= 0) {
      return;
    }
    this.pollTimer = setTimeout(() => {
      void this.pollBooks();
    }, delay);
  }

  private async pollBooks(): Promise<void> {
    const market = this.market;
    if (!market) {
      return;
    }

    try {
      const books = await Promise.all(
        market.outcomes.map(async (outcome) => {
          const url = `${this.clobHost.replace(/\/$/, "")}/book?token_id=${encodeURIComponent(outcome.assetId)}`;
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error(`CLOB book refresh failed: ${response.status}`);
          }
          return (await response.json()) as BookSnapshotPayload;
        })
      );

      if (this.market !== market) {
        return;
      }

      const snapshots = books.map((book) => this.store.applySnapshot(book));
      this.broadcast({
        type: "book_update",
        wsStatus: this.wsStatus,
        books: snapshots,
        receivedAt: Date.now()
      });
    } catch (error) {
      this.broadcast({
        type: "status",
        wsStatus: this.wsStatus,
        message: error instanceof Error ? error.message : "CLOB book refresh failed",
        receivedAt: Date.now()
      });
    } finally {
      if (this.market === market) {
        this.scheduleBookPoll();
      }
    }
  }

  private scheduleReconnect(): void {
    if (!this.market) {
      return;
    }
    this.reconnectTimer = setTimeout(() => this.connect(), 1_500);
  }

  private closeSocket(): void {
    this.clearTimers();
    const socket = this.socket;
    if (socket) {
      this.socket = undefined;
      socket.removeAllListeners();
      socket.on("error", () => {});

      if (socket.readyState === WebSocket.CONNECTING) {
        socket.terminate();
      } else if (socket.readyState === WebSocket.OPEN) {
        socket.close();
      }
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private clearPollTimer(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
  }
}

export interface PriceLevel {
  price: number;
  size: number;
}

interface RawPriceLevel {
  price: string | number;
  size: string | number;
}

export interface BookMessage {
  event_type: "book";
  asset_id: string;
  market: string;
  bids: RawPriceLevel[];
  asks: RawPriceLevel[];
  timestamp?: string | number;
  hash?: string;
}

export type BookSnapshotPayload = Omit<BookMessage, "event_type">;

export interface PriceChange {
  asset_id: string;
  price: string | number;
  size: string | number;
  side: "BUY" | "SELL" | string;
  best_bid?: string | number;
  best_ask?: string | number;
}

export interface PriceChangeMessage {
  event_type: "price_change";
  market: string;
  price_changes: PriceChange[];
  timestamp?: string | number;
}

export interface BestBidAskMessage {
  event_type: "best_bid_ask";
  asset_id: string;
  market: string;
  best_bid?: string | number;
  best_ask?: string | number;
  spread?: string | number;
  timestamp?: string | number;
}

export interface LastTradeMessage {
  event_type: "last_trade_price";
  asset_id: string;
  market: string;
  price: string | number;
  side: "BUY" | "SELL" | string;
  size: string | number;
  timestamp?: string | number;
}

export type MarketWsMessage =
  | BookMessage
  | PriceChangeMessage
  | BestBidAskMessage
  | LastTradeMessage
  | Record<string, unknown>;

export interface OrderBookSnapshot {
  assetId: string;
  market: string;
  bids: PriceLevel[];
  asks: PriceLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  updatedAt: number;
  receivedAt: number;
  lastTrade?: {
    price: number;
    size: number;
    side: string;
    timestamp: number;
  };
}

interface InternalBook {
  assetId: string;
  market: string;
  bids: Map<number, number>;
  asks: Map<number, number>;
  updatedAt: number;
  receivedAt: number;
  lastTrade?: OrderBookSnapshot["lastTrade"];
}

function numeric(value: string | number | undefined): number | null {
  if (value === undefined) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function messageTime(timestamp: string | number | undefined): number {
  const parsed = numeric(timestamp);
  if (parsed === null) {
    return Date.now();
  }
  return parsed < 1_000_000_000_000 ? parsed * 1_000 : parsed;
}

function sortedLevels(levels: Map<number, number>, direction: "asc" | "desc"): PriceLevel[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...levels.entries()]
    .map(([price, size]) => ({ price, size }))
    .sort((a, b) => sign * (a.price - b.price));
}

function setLevel(levels: Map<number, number>, price: string | number, size: string | number): void {
  const parsedPrice = numeric(price);
  const parsedSize = numeric(size);

  if (parsedPrice === null || parsedSize === null) {
    return;
  }

  if (parsedSize <= 0) {
    levels.delete(parsedPrice);
    return;
  }

  levels.set(parsedPrice, parsedSize);
}

function pruneLevelsPastTop(levels: Map<number, number>, topPrice: number, side: "bid" | "ask"): void {
  for (const price of levels.keys()) {
    if ((side === "bid" && price > topPrice) || (side === "ask" && price < topPrice)) {
      levels.delete(price);
    }
  }
}

function snapshotFromBook(book: InternalBook): OrderBookSnapshot {
  const bids = sortedLevels(book.bids, "desc");
  const asks = sortedLevels(book.asks, "asc");
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;

  return {
    assetId: book.assetId,
    market: book.market,
    bids,
    asks,
    bestBid,
    bestAsk,
    spread: bestBid === null || bestAsk === null ? null : bestAsk - bestBid,
    updatedAt: book.updatedAt,
    receivedAt: book.receivedAt,
    lastTrade: book.lastTrade
  };
}

export class OrderBookStore {
  private readonly books = new Map<string, InternalBook>();

  applyMessage(message: MarketWsMessage): OrderBookSnapshot[] {
    if (message.event_type === "book") {
      return [this.applyBook(message as BookMessage)];
    }

    if (message.event_type === "price_change") {
      return this.applyPriceChange(message as PriceChangeMessage);
    }

    if (message.event_type === "best_bid_ask") {
      return [this.applyBestBidAsk(message as BestBidAskMessage)];
    }

    if (message.event_type === "last_trade_price") {
      return [this.applyLastTrade(message as LastTradeMessage)];
    }

    return [];
  }

  applySnapshot(snapshot: BookSnapshotPayload): OrderBookSnapshot {
    return this.applyBook({ event_type: "book", ...snapshot });
  }

  getSnapshot(assetId: string): OrderBookSnapshot | undefined {
    const book = this.books.get(assetId);
    return book ? snapshotFromBook(book) : undefined;
  }

  getAllSnapshots(): OrderBookSnapshot[] {
    return [...this.books.values()].map(snapshotFromBook);
  }

  clear(): void {
    this.books.clear();
  }

  private applyBook(message: BookMessage): OrderBookSnapshot {
    const receivedAt = Date.now();
    const bids = new Map<number, number>();
    const asks = new Map<number, number>();

    for (const level of message.bids ?? []) {
      setLevel(bids, level.price, level.size);
    }
    for (const level of message.asks ?? []) {
      setLevel(asks, level.price, level.size);
    }

    const book: InternalBook = {
      assetId: message.asset_id,
      market: message.market,
      bids,
      asks,
      updatedAt: messageTime(message.timestamp),
      receivedAt
    };

    this.books.set(message.asset_id, book);
    return snapshotFromBook(book);
  }

  private applyPriceChange(message: PriceChangeMessage): OrderBookSnapshot[] {
    const updated: OrderBookSnapshot[] = [];
    const updatedAt = messageTime(message.timestamp);
    const receivedAt = Date.now();

    for (const change of message.price_changes ?? []) {
      const book = this.ensureBook(change.asset_id, message.market, updatedAt, receivedAt);
      const side = change.side.toUpperCase() === "BUY" ? book.bids : book.asks;
      setLevel(side, change.price, change.size);
      book.updatedAt = updatedAt;
      book.receivedAt = receivedAt;
      updated.push(snapshotFromBook(book));
    }

    return updated;
  }

  private applyBestBidAsk(message: BestBidAskMessage): OrderBookSnapshot {
    const updatedAt = messageTime(message.timestamp);
    const receivedAt = Date.now();
    const book = this.ensureBook(message.asset_id, message.market, updatedAt, receivedAt);
    const bestBid = numeric(message.best_bid);
    const bestAsk = numeric(message.best_ask);

    if (bestBid !== null) {
      pruneLevelsPastTop(book.bids, bestBid, "bid");
      if (!book.bids.has(bestBid)) {
        book.bids.set(bestBid, 0);
      }
    }
    if (bestAsk !== null) {
      pruneLevelsPastTop(book.asks, bestAsk, "ask");
      if (!book.asks.has(bestAsk)) {
        book.asks.set(bestAsk, 0);
      }
    }

    book.updatedAt = updatedAt;
    book.receivedAt = receivedAt;
    return snapshotFromBook(book);
  }

  private applyLastTrade(message: LastTradeMessage): OrderBookSnapshot {
    const updatedAt = messageTime(message.timestamp);
    const receivedAt = Date.now();
    const book = this.ensureBook(message.asset_id, message.market, updatedAt, receivedAt);
    const price = numeric(message.price);
    const size = numeric(message.size);

    if (price !== null && size !== null) {
      book.lastTrade = {
        price,
        size,
        side: message.side,
        timestamp: updatedAt
      };
    }

    book.updatedAt = updatedAt;
    book.receivedAt = receivedAt;
    return snapshotFromBook(book);
  }

  private ensureBook(assetId: string, market: string, updatedAt: number, receivedAt = Date.now()): InternalBook {
    const existing = this.books.get(assetId);
    if (existing) {
      return existing;
    }

    const book: InternalBook = {
      assetId,
      market,
      bids: new Map(),
      asks: new Map(),
      updatedAt,
      receivedAt
    };

    this.books.set(assetId, book);
    return book;
  }
}

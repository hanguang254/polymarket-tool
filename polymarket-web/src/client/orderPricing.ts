export type OrderKind = "market" | "limit";
export type LimitPriceMode = "best" | "custom";
export type Side = "BUY" | "SELL";

export interface QuoteBook {
  bestAsk: number | null;
  bestBid: number | null;
}

export function resolveTradePrice(
  orderKind: OrderKind,
  side: Side,
  manualPrice: string,
  book?: QuoteBook,
  limitPriceMode: LimitPriceMode = "best"
): number {
  const manual = Number(manualPrice);
  const fallback = Number.isFinite(manual) ? manual : 0.5;

  if (orderKind === "limit") {
    if (limitPriceMode === "custom") {
      return fallback;
    }

    const makerPrice = side === "BUY" ? book?.bestBid : book?.bestAsk;
    return makerPrice ?? fallback;
  }

  const bookPrice = side === "BUY" ? book?.bestAsk : book?.bestBid;
  return bookPrice ?? fallback;
}

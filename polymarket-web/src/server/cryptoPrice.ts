export type CryptoPriceVariant = "fiveminute" | "fifteenminute";

export interface CryptoPriceRequest {
  symbol: string;
  variant: CryptoPriceVariant;
  eventStartTime: string;
  decimals: number;
}

export interface CryptoPriceToBeat extends CryptoPriceRequest {
  slug: string;
  openPrice: number;
  closePrice: number | null;
  timestamp: number | null;
  completed: boolean;
  incomplete: boolean;
  cached: boolean;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

type Fetcher = (url: string) => Promise<FetchResponse>;

const displayDecimals: Record<string, number> = {
  BTC: 2,
  ETH: 2,
  SOL: 2,
  BNB: 4,
  XRP: 4,
  DOGE: 6
};

function compactIso(timestampSeconds: number): string {
  return new Date(timestampSeconds * 1_000).toISOString().replace(".000Z", "Z");
}

function numberField(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function booleanField(payload: Record<string, unknown>, key: string): boolean {
  return payload[key] === true;
}

export function priceDisplayDecimals(symbol: string): number {
  return displayDecimals[symbol.trim().toUpperCase()] ?? 2;
}

export function parseCryptoPriceSlug(slug: string): CryptoPriceRequest {
  const match = slug.trim().toLowerCase().match(/^([a-z0-9]+)-updown-(5m|15m)-(\d{10})$/);
  if (!match) {
    throw new Error("Price To Beat only supports crypto up/down 5m and 15m market slugs.");
  }

  const symbol = match[1].toUpperCase();
  return {
    symbol,
    variant: match[2] === "5m" ? "fiveminute" : "fifteenminute",
    eventStartTime: compactIso(Number(match[3])),
    decimals: priceDisplayDecimals(symbol)
  };
}

export async function fetchCryptoPriceToBeat(
  slug: string,
  options: { host?: string; fetcher?: Fetcher } = {}
): Promise<CryptoPriceToBeat> {
  const request = parseCryptoPriceSlug(slug);
  const host = options.host ?? "https://polymarket.com";
  const fetcher = options.fetcher ?? ((url: string) => fetch(url));
  const url = new URL("/api/crypto/crypto-price", host);
  url.searchParams.set("symbol", request.symbol);
  url.searchParams.set("variant", request.variant);
  url.searchParams.set("eventStartTime", request.eventStartTime);

  const response = await fetcher(url.toString());
  if (!response.ok) {
    throw new Error(`Polymarket Price To Beat failed: ${response.status}`);
  }

  const payload = (await response.json()) as Record<string, unknown>;
  const openPrice = numberField(payload, "openPrice");
  if (openPrice === null) {
    throw new Error("Polymarket Price To Beat response is missing openPrice.");
  }

  return {
    ...request,
    slug,
    openPrice,
    closePrice: numberField(payload, "closePrice"),
    timestamp: numberField(payload, "timestamp"),
    completed: booleanField(payload, "completed"),
    incomplete: booleanField(payload, "incomplete"),
    cached: booleanField(payload, "cached")
  };
}

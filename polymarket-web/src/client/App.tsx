import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  appendBinanceDirectionSample,
  directionalConfidence,
  estimateBinanceDirectionPrediction,
  type BinanceDirectionHistory
} from "./binanceDirectionPrediction.js";
import { outcomeBookColumns } from "./bookDepth.js";
import { appendCurrentPriceTrend, currentPriceRange, type CurrentPriceTrend } from "./currentPriceTrend.js";
import { linePath, pointY } from "./diffChart.js";
import { formatMarketCountdown } from "./marketCountdown.js";
import { resolveTradePrice, type LimitPriceMode } from "./orderPricing.js";
import { priceMoveFromTarget } from "./priceMove.js";
import { markPositionToMarket } from "./positionValue.js";
import { formatPresetSize, presetSizeValue } from "./sizePresets.js";
import { formatTradeReceipt } from "./tradeReceipt.js";

interface MarketOutcome {
  name: string;
  assetId: string;
}

interface Market {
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
}

interface PriceLevel {
  price: number;
  size: number;
}

interface BookSnapshot {
  assetId: string;
  market: string;
  bids: PriceLevel[];
  asks: PriceLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  updatedAt: number;
  receivedAt?: number;
  lastTrade?: {
    price: number;
    size: number;
    side: string;
    timestamp: number;
  };
}

interface PriceFeedRow {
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

interface PositionView {
  marketId: string;
  question: string;
  tags: string[];
  pnlUsdc: number;
  roiPct: number;
  volumeUsdc: number;
  lastTradeAt: string;
  exposures: PositionExposureView[];
  ordersError?: string;
}

interface PositionExposureView {
  tokenId: string;
  outcome: string;
  shares: number;
  costUsdc: number;
  proceedsUsdc: number;
  netCostUsdc: number;
}

interface PositionsPayload {
  enabled: boolean;
  source?: "clob_local" | "polyedge";
  reason?: "missing_api_key" | "missing_trader_address" | "trading_disabled" | "missing_private_key" | "missing_rpc_url";
  positions: PositionView[];
  totalCount: number;
  ledgerCount?: number;
  latestLedgerRecord?: unknown;
  openOrders?: OpenOrderView[];
  lastSyncedAt?: string;
  error?: string;
}

interface OpenOrderView {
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

interface OpenOrdersPayload {
  enabled: boolean;
  reason?: "trading_disabled" | "missing_private_key" | "missing_rpc_url";
  orders: OpenOrderView[];
  error?: string;
}

interface BalancePayload {
  enabled: boolean;
  reason?: "trading_disabled" | "missing_private_key" | "missing_rpc_url";
  collateralBalance: number | null;
  conditionalBalance: number | null;
  lastSyncedAt?: string;
  error?: string;
}

interface PriceToBeatPayload {
  symbol: string;
  slug: string;
  openPrice: number;
  closePrice: number | null;
  timestamp: number | null;
  completed: boolean;
  incomplete: boolean;
  cached: boolean;
  decimals: number;
}

interface PublicConfig {
  tradingEnabled: boolean;
  clobHost: string;
  marketWsUrl: string;
  chainId: number;
  signatureType: number;
  hasPrivateKey: boolean;
  hasFunderAddress: boolean;
  hasPolyEdgeKey: boolean;
  polyEdgeTraderAddress: string;
}

type Side = "BUY" | "SELL";
type OrderKind = "market" | "limit";
type OrderType = "FAK" | "FOK" | "GTC" | "GTD";
type MarketInterval = "5m" | "15m";

const marketSymbols = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "HYPE"] as const;
const diffColors: Record<string, string> = {
  BTC: "#007c59",
  ETH: "#246bb2",
  SOL: "#8a5a00",
  BNB: "#7c5cc4",
  XRP: "#bd3037",
  DOGE: "#c05a00",
  HYPE: "#4b5563"
};
const diffChartWidth = 520;
const diffChartHeight = 190;
const sizePresetPercents = [0.25, 0.5, 0.75, 1] as const;

interface StreamMessage {
  type: string;
  config?: PublicConfig;
  wsStatus?: "connecting" | "connected" | "closed" | "error";
  market?: Market;
  books?: BookSnapshot[];
  priceRows?: PriceFeedRow[];
  rows?: PriceFeedRow[];
  nextSlug?: string | null;
  rollAt?: number | null;
  receivedAt?: number;
  message?: string;
}

function fmt(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return value.toFixed(digits);
}

function ms(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return `${Math.round(value)}ms`;
}

function compact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
}

function money(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
}

function priceDecimals(symbol: string): number {
  const decimals: Record<string, number> = {
    BTC: 2,
    ETH: 2,
    SOL: 2,
    BNB: 4,
    XRP: 4,
    DOGE: 6
  };
  return decimals[symbol.toUpperCase()] ?? 2;
}

function usd(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(value);
}

function signedUsd(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return `${value >= 0 ? "+" : "-"}${usd(Math.abs(value), digits)}`;
}

function pct(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return `${(value * 100).toFixed(digits)}%`;
}

function signedDecimal(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function secondsLabel(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  const seconds = Math.max(0, Math.round(value));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes > 0 ? `${minutes}:${remainder.toString().padStart(2, "0")}` : `${seconds}s`;
}

function shortTime(value: string): string {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function submittedMs(value: unknown): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return 0;
  }
  const submittedAt = (value as { submittedAt?: unknown }).submittedAt;
  const parsed = typeof submittedAt === "string" ? Date.parse(submittedAt) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function total(levels: PriceLevel[], index: number): number {
  return levels.slice(0, index + 1).reduce((sum, level) => sum + level.size, 0);
}

function wsUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

function delay(msValue: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, msValue));
}

function defaultSymbolFromUrl(): string {
  const url = new URL(window.location.href);
  const symbol = (url.searchParams.get("symbol") || "BTC").toUpperCase();
  return marketSymbols.includes(symbol as (typeof marketSymbols)[number]) ? symbol : "BTC";
}

function defaultIntervalFromUrl(): MarketInterval {
  const url = new URL(window.location.href);
  return url.searchParams.get("interval") === "15m" ? "15m" : "5m";
}

export default function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [market, setMarket] = useState<Market | null>(null);
  const [marketSymbol, setMarketSymbol] = useState(defaultSymbolFromUrl);
  const [marketInterval, setMarketInterval] = useState<MarketInterval>(defaultIntervalFromUrl);
  const [books, setBooks] = useState<Record<string, BookSnapshot>>({});
  const [priceRows, setPriceRows] = useState<PriceFeedRow[]>([]);
  const [currentTrend, setCurrentTrend] = useState<CurrentPriceTrend>({ key: "", points: [] });
  const [binanceDirectionHistory, setBinanceDirectionHistory] = useState<BinanceDirectionHistory>({ key: "", samples: [] });
  const [selectedAssetId, setSelectedAssetId] = useState("");
  const [status, setStatus] = useState("Disconnected");
  const [now, setNow] = useState(Date.now());
  const [price, setPrice] = useState("0.50");
  const [size, setSize] = useState("5");
  const [orderKind, setOrderKind] = useState<OrderKind>("market");
  const [limitPriceMode, setLimitPriceMode] = useState<LimitPriceMode>("best");
  const [orderType, setOrderType] = useState<OrderType>("FAK");
  const [lastTradeResponse, setLastTradeResponse] = useState<unknown>(null);
  const [positions, setPositions] = useState<PositionsPayload | null>(null);
  const [positionsStatus, setPositionsStatus] = useState("Not loaded");
  const [openOrders, setOpenOrders] = useState<OpenOrdersPayload | null>(null);
  const [openOrdersStatus, setOpenOrdersStatus] = useState("No market loaded");
  const [balance, setBalance] = useState<BalancePayload | null>(null);
  const [balanceStatus, setBalanceStatus] = useState("No balance");
  const [priceToBeat, setPriceToBeat] = useState<PriceToBeatPayload | null>(null);
  const [priceToBeatStatus, setPriceToBeatStatus] = useState("-");
  const [bookWsStatus, setBookWsStatus] = useState("Idle");
  const [lastBookReceivedAt, setLastBookReceivedAt] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingPositions, setIsLoadingPositions] = useState(false);
  const [isLoadingOpenOrders, setIsLoadingOpenOrders] = useState(false);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);
  const [cancelingOrderId, setCancelingOrderId] = useState<string | null>(null);
  const latestMarketRequestId = useRef(0);
  const priceToBeatRequestId = useRef(0);
  const currentMoveRef = useRef<number | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    void loadPositions();
  }, [market?.conditionId]);

  useEffect(() => {
    void loadOpenOrders();
  }, [market?.conditionId]);

  useEffect(() => {
    const socket = new WebSocket(wsUrl());
    socket.addEventListener("open", () => setStatus("Connected"));
    socket.addEventListener("close", () => setStatus("Disconnected"));
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data) as StreamMessage;
      if (message.config) {
        setConfig(message.config);
      }
      if (message.market) {
        setMarket(message.market);
        setBooks({});
        setSelectedAssetId(message.market.outcomes[0]?.assetId || "");
      }
      if (message.wsStatus) {
        setBookWsStatus(message.wsStatus);
      }
      if (message.books?.length) {
        setBooks((current) => {
          const next = { ...current };
          for (const book of message.books ?? []) {
            next[book.assetId] = book;
          }
          return next;
        });
        setLastBookReceivedAt(message.receivedAt ?? Date.now());
      }
      if (message.priceRows?.length) {
        setPriceRows(message.priceRows);
      }
      if (message.rows?.length) {
        setPriceRows(message.rows);
      }
      if (message.message) {
        setStatus(message.message);
      }
    });

    return () => socket.close();
  }, []);

  useEffect(() => {
    void loadLatestMarket();
  }, [marketSymbol, marketInterval]);

  useEffect(() => {
    void loadPriceToBeat(market);
  }, [market?.eventSlug, market?.slug]);

  const outcomes = market?.outcomes ?? [];
  const selectedOutcome = outcomes.find((outcome) => outcome.assetId === selectedAssetId) ?? outcomes[0];
  const selectedBook = selectedOutcome ? books[selectedOutcome.assetId] : undefined;
  useEffect(() => {
    void loadBalance();
  }, [selectedOutcome?.assetId, config?.tradingEnabled]);

  const targetSymbol = priceToBeat?.symbol ?? marketSymbol;
  const targetDigits = priceToBeat?.decimals ?? priceDecimals(targetSymbol);
  const targetPriceRow = priceRows.find((row) => row.symbol === targetSymbol);
  const chainlinkReferencePrice = targetPriceRow?.chainlinkPrice ?? null;
  const currentMove = priceMoveFromTarget(chainlinkReferencePrice, priceToBeat?.openPrice);
  const currentTrendKey = priceToBeat ? `${market?.slug ?? targetSymbol}:${priceToBeat.openPrice}` : market?.slug ?? "";
  const binanceDirectionKey = priceToBeat ? `${currentTrendKey}:${targetSymbol}:binance-only` : "";
  const currentTrendPoints = currentTrend.key === currentTrendKey ? currentTrend.points : [];
  const binanceDirectionSamples =
    binanceDirectionHistory.key === binanceDirectionKey ? binanceDirectionHistory.samples : [];
  const currentTrendMinSpan = Math.max(10 ** -targetDigits * 20, 0.00001);
  const quickDisabled = isSubmitting || isLoading || outcomes.length === 0;
  const collateralBalance = balance?.collateralBalance ?? null;
  const conditionalBalance = balance?.conditionalBalance ?? null;
  const buyPresetDisabled = isLoadingBalance || !balance?.enabled || collateralBalance === null || collateralBalance <= 0;
  const sellPresetDisabled = isLoadingBalance || !balance?.enabled || conditionalBalance === null || conditionalBalance <= 0;
  const lastTradeReceipt = useMemo(() => formatTradeReceipt(lastTradeResponse), [lastTradeResponse]);
  const marketCountdown = useMemo(() => formatMarketCountdown(market?.endDate, now), [market?.endDate, now]);
  const secondsToExpiry = useMemo(() => {
    if (!market?.endDate) {
      return null;
    }
    const endMs = new Date(market.endDate).getTime();
    return Number.isNaN(endMs) ? null : Math.max(0, (endMs - now) / 1_000);
  }, [market?.endDate, now]);
  const currentTrendRange = useMemo(
    () => currentPriceRange(currentTrendPoints, currentTrendMinSpan),
    [currentTrendMinSpan, currentTrendPoints]
  );
  const currentZeroY = pointY(0, diffChartHeight, currentTrendRange);
  const showCurrentZero = currentTrendRange.min <= 0 && currentTrendRange.max >= 0;
  const currentTrendColor = diffColors[targetSymbol] ?? "#007c59";
  const firstTrendPoint = currentTrendPoints[0]?.value;
  const upOutcome = outcomes.find((outcome) => outcome.name.toLowerCase() === "up") ?? outcomes[0];
  const downOutcome = outcomes.find((outcome) => outcome.name.toLowerCase() === "down") ?? outcomes[1];
  const upBestAsk = upOutcome ? books[upOutcome.assetId]?.bestAsk ?? null : null;
  const downBestAsk = downOutcome ? books[downOutcome.assetId]?.bestAsk ?? null : null;
  const binancePrediction = useMemo(
    () =>
      estimateBinanceDirectionPrediction(binanceDirectionSamples, {
        targetPrice: priceToBeat?.openPrice,
        targetDigits,
        secondsToExpiry,
        upAsk: upBestAsk,
        downAsk: downBestAsk
      }),
    [binanceDirectionSamples, downBestAsk, priceToBeat?.openPrice, secondsToExpiry, targetDigits, upBestAsk]
  );
  const predictionClass =
    binancePrediction?.signal === "UP" ? "pos" : binancePrediction?.signal === "DOWN" ? "neg" : "";
  const predictionConfidence = binancePrediction
    ? directionalConfidence(binancePrediction.signal, binancePrediction.upProbability)
    : null;
  const bookColumns = useMemo(() => outcomeBookColumns(outcomes, books), [books, outcomes]);

  useEffect(() => {
    currentMoveRef.current = currentMove;
  }, [currentMove]);

  useEffect(() => {
    if (!currentTrendKey) {
      setCurrentTrend({ key: "", points: [] });
      return;
    }

    const sample = () => {
      setCurrentTrend((history) =>
        appendCurrentPriceTrend(history, currentTrendKey, currentMoveRef.current, Date.now(), 600, 1_000)
      );
    };

    sample();
    const timer = window.setInterval(sample, 1_000);
    return () => window.clearInterval(timer);
  }, [currentTrendKey]);

  useEffect(() => {
    if (!binanceDirectionKey) {
      setBinanceDirectionHistory({ key: "", samples: [] });
      return;
    }

    setBinanceDirectionHistory((history) =>
      appendBinanceDirectionSample(
        history,
        binanceDirectionKey,
        {
          tradePrice: targetPriceRow?.binanceTradePrice,
          bidPrice: targetPriceRow?.binanceBidPrice,
          bidQuantity: targetPriceRow?.binanceBidQuantity,
          askPrice: targetPriceRow?.binanceAskPrice,
          askQuantity: targetPriceRow?.binanceAskQuantity
        },
        Date.now(),
        900,
        250
      )
    );
  }, [
    binanceDirectionKey,
    targetPriceRow?.binanceAskPrice,
    targetPriceRow?.binanceAskQuantity,
    targetPriceRow?.binanceBidPrice,
    targetPriceRow?.binanceBidQuantity,
    targetPriceRow?.binanceTradePrice
  ]);

  useEffect(() => {
    if (orderKind === "limit" && limitPriceMode === "best") {
      syncLimitPrice(selectedOutcome, "BUY");
    }
  }, [limitPriceMode, orderKind, selectedOutcome?.assetId, selectedBook?.bestBid]);

  async function loadLatestMarket(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const requestId = latestMarketRequestId.current + 1;
    latestMarketRequestId.current = requestId;
    setIsLoading(true);
    setStatus(`Loading ${marketSymbol} ${marketInterval} latest`);
    setLastTradeResponse(null);
    setBooks({});
    setMarket(null);
    setSelectedAssetId("");
    try {
      const params = new URLSearchParams({ symbol: marketSymbol, interval: marketInterval });
      const response = await fetch(`/api/latest-market?${params.toString()}`);
      const data = (await response.json()) as { market?: Market; books?: BookSnapshot[]; error?: string };
      if (!response.ok) {
        throw new Error(data.error || "Failed to load market");
      }
      if (requestId !== latestMarketRequestId.current) {
        return;
      }
      if (data.market) {
        setMarket(data.market);
        setSelectedAssetId(data.market.outcomes[0]?.assetId || "");
        window.history.replaceState(null, "", `?${params.toString()}`);
      }
      setBooks(Object.fromEntries((data.books ?? []).map((book) => [book.assetId, book])));
      setStatus(`${marketSymbol} latest loaded`);
    } catch (error) {
      if (requestId === latestMarketRequestId.current) {
        setStatus(error instanceof Error ? error.message : "Failed to load market");
      }
    } finally {
      if (requestId === latestMarketRequestId.current) {
        setIsLoading(false);
      }
    }
  }

  async function loadPriceToBeat(nextMarket: Market | null) {
    const slug = nextMarket?.eventSlug || nextMarket?.slug;
    const requestId = priceToBeatRequestId.current + 1;
    priceToBeatRequestId.current = requestId;

    if (!slug) {
      setPriceToBeat(null);
      setPriceToBeatStatus("-");
      return;
    }

    setPriceToBeat(null);
    setPriceToBeatStatus("...");
    try {
      const response = await fetch(`/api/price-to-beat/${encodeURIComponent(slug)}`);
      const data = (await response.json()) as PriceToBeatPayload & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "Failed to load Price To Beat");
      }
      if (requestId !== priceToBeatRequestId.current) {
        return;
      }
      setPriceToBeat(data);
      setPriceToBeatStatus(data.cached ? "cached" : "live");
    } catch (error) {
      if (requestId === priceToBeatRequestId.current) {
        setPriceToBeat(null);
        setPriceToBeatStatus(error instanceof Error ? error.message : "Failed to load Price To Beat");
      }
    }
  }

  function priceFor(outcome: MarketOutcome, side: Side): number {
    return resolveTradePrice(orderKind, side, price, books[outcome.assetId], limitPriceMode);
  }

  function syncLimitPrice(outcome: MarketOutcome | undefined, side: Side = "BUY") {
    if (!outcome) {
      return;
    }

    const book = books[outcome.assetId];
    const quote = side === "BUY" ? book?.bestBid : book?.bestAsk;
    if (quote !== null && quote !== undefined && Number.isFinite(quote)) {
      setPrice(quote.toFixed(3));
    }
  }

  async function submitTrade(outcome: MarketOutcome, side: Side) {
    const resolvedPrice = priceFor(outcome, side);
    const resolvedSize = Number(size);

    setIsSubmitting(true);
    setLastTradeResponse(null);
    try {
      const response = await fetch("/api/trade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetId: outcome.assetId,
          outcome: outcome.name,
          marketId: market?.conditionId ?? "",
          marketSlug: market?.slug ?? "",
          question: market?.question ?? "",
          side,
          orderKind,
          orderType,
          price: resolvedPrice,
          size: resolvedSize,
          tickSize: market?.tickSize ?? "0.01",
          negRisk: market?.negRisk ?? false
        })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Trade request failed");
      }
      setLastTradeResponse(data);
      setStatus(data.status === "dry_run" ? "Dry-run trade captured" : "Trade submitted");
      void refreshPortfolioAfterTrade();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Trade request failed";
      setLastTradeResponse(message);
      setStatus(message);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function loadPositions(nextStatus = "Loading") {
    setIsLoadingPositions(true);
    setPositionsStatus(nextStatus);
    try {
      const response = await fetch(`/api/positions?fresh=${Date.now()}`, { cache: "no-store" });
      const data = (await response.json()) as PositionsPayload;
      if (!response.ok) {
        throw new Error(data.error || "Failed to load positions");
      }
      setPositions(data);
      if (data.openOrders) {
        const openOrdersFallbackReason =
          data.reason === "trading_disabled" || data.reason === "missing_private_key" || data.reason === "missing_rpc_url"
            ? data.reason
            : undefined;
        setOpenOrders({
          enabled: data.enabled,
          reason: openOrdersFallbackReason,
          orders: data.openOrders
        });
        setOpenOrdersStatus(data.enabled ? `${data.openOrders.length} open` : openOrdersReason(openOrdersFallbackReason));
      }
      if (!data.enabled) {
        setPositionsStatus(positionsReason(data.reason));
      } else {
        const source = data.source === "clob_local" ? "local" : "current";
        setPositionsStatus(`${data.positions.length} ${source}`);
        if (data.latestLedgerRecord) {
          setLastTradeResponse((current: unknown) =>
            submittedMs(data.latestLedgerRecord) >= submittedMs(current) ? data.latestLedgerRecord : current
          );
        }
      }
    } catch (error) {
      setPositionsStatus(error instanceof Error ? error.message : "Failed to load positions");
    } finally {
      setIsLoadingPositions(false);
    }
  }

  async function refreshPortfolioAfterTrade() {
    for (const [index, waitMs] of [0, 750, 1_750, 3_500, 7_000, 13_000, 22_000].entries()) {
      if (waitMs > 0) {
        await delay(waitMs);
      }
      await loadPositions(index === 0 ? "Refreshing positions" : `Refreshing positions ${index + 1}/7`);
      await loadOpenOrders(index === 0 ? "Refreshing open orders" : `Refreshing open orders ${index + 1}/7`);
      await loadBalance({ fresh: true, nextStatus: index === 0 ? "Refreshing balance" : `Refreshing balance ${index + 1}/7` });
    }
  }

  function openOrdersReason(reason: OpenOrdersPayload["reason"] | undefined): string {
    if (reason === "trading_disabled") {
      return "Trading is dry-run";
    }
    if (reason === "missing_private_key") {
      return "Set PRIVATE_KEY";
    }
    if (reason === "missing_rpc_url") {
      return "Set POLYGON_RPC_URL";
    }
    return "Unavailable";
  }

  function balanceReason(reason: BalancePayload["reason"] | undefined): string {
    if (reason === "trading_disabled") {
      return "Dry run";
    }
    if (reason === "missing_private_key") {
      return "Set PRIVATE_KEY";
    }
    if (reason === "missing_rpc_url") {
      return "Set RPC";
    }
    return "Unavailable";
  }

  function positionsReason(reason: PositionsPayload["reason"] | undefined): string {
    if (reason === "missing_api_key") {
      return "Set POLYEDGE_API_KEY";
    }
    if (reason === "missing_trader_address") {
      return "Set trader address";
    }
    if (reason === "trading_disabled") {
      return "Trading is dry-run";
    }
    if (reason === "missing_private_key") {
      return "Set PRIVATE_KEY";
    }
    if (reason === "missing_rpc_url") {
      return "Set POLYGON_RPC_URL";
    }
    return "Unavailable";
  }

  async function loadBalance(options: { fresh?: boolean; nextStatus?: string } = {}) {
    if (!selectedOutcome?.assetId) {
      setBalance(null);
      setBalanceStatus("No market");
      return;
    }

    setIsLoadingBalance(true);
    setBalanceStatus(options.nextStatus ?? "Loading balance");
    try {
      const params = new URLSearchParams({ asset_id: selectedOutcome.assetId, fresh: options.fresh ? "1" : "0" });
      const response = await fetch(`/api/balance?${params.toString()}`, { cache: "no-store" });
      const data = (await response.json()) as BalancePayload;
      if (!response.ok) {
        throw new Error(data.error || "Failed to load balance");
      }
      setBalance(data);
      if (!data.enabled) {
        setBalanceStatus(balanceReason(data.reason));
      } else {
        const collateral = data.collateralBalance === null ? "-" : money(data.collateralBalance);
        const shares = data.conditionalBalance === null ? "-" : compact(data.conditionalBalance);
        setBalanceStatus(`USDC ${collateral} / ${selectedOutcome.name} ${shares}`);
      }
    } catch (error) {
      setBalanceStatus(error instanceof Error ? error.message : "Failed to load balance");
    } finally {
      setIsLoadingBalance(false);
    }
  }

  async function loadOpenOrders(nextStatus = "Loading") {
    if (!market?.conditionId) {
      setOpenOrders(null);
      setOpenOrdersStatus("No market loaded");
      return;
    }

    setIsLoadingOpenOrders(true);
    setOpenOrdersStatus(nextStatus);
    try {
      const params = new URLSearchParams({ market: market.conditionId, fresh: String(Date.now()) });
      const response = await fetch(`/api/open-orders?${params.toString()}`, { cache: "no-store" });
      const data = (await response.json()) as OpenOrdersPayload;
      if (!response.ok) {
        throw new Error(data.error || "Failed to load open orders");
      }
      setOpenOrders(data);
      setOpenOrdersStatus(data.enabled ? `${data.orders.length} open` : openOrdersReason(data.reason));
    } catch (error) {
      setOpenOrdersStatus(error instanceof Error ? error.message : "Failed to load open orders");
    } finally {
      setIsLoadingOpenOrders(false);
    }
  }

  async function cancelOpenOrder(orderId: string) {
    setCancelingOrderId(orderId);
    setOpenOrdersStatus("Canceling order");
    try {
      const response = await fetch(`/api/open-orders/${encodeURIComponent(orderId)}/cancel`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Failed to cancel order");
      }
      setLastTradeResponse(data);
      await loadOpenOrders("Canceled, refreshing");
      await loadPositions("Canceled, refreshing positions");
      await loadBalance({ fresh: true, nextStatus: "Refreshing balance" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to cancel order";
      setLastTradeResponse(message);
      setOpenOrdersStatus(message);
    } finally {
      setCancelingOrderId(null);
    }
  }

  function setKind(kind: OrderKind) {
    setOrderKind(kind);
    setOrderType(kind === "market" ? "FAK" : "GTC");
    if (kind === "limit" && limitPriceMode === "best") {
      syncLimitPrice(selectedOutcome, "BUY");
    }
  }

  function updateManualPrice(nextPrice: string) {
    setPrice(nextPrice);
    if (orderKind === "limit") {
      setLimitPriceMode("custom");
    }
  }

  function pickBookLevel(outcome: MarketOutcome, level: PriceLevel) {
    setSelectedAssetId(outcome.assetId);
    updateManualPrice(level.price.toFixed(3));
  }

  function useBestLimitPrice() {
    setLimitPriceMode("best");
    syncLimitPrice(selectedOutcome, "BUY");
  }

  function applySizePreset(side: Side, percent: number) {
    if (!selectedOutcome) {
      return;
    }

    const value = presetSizeValue({
      side,
      orderKind,
      percent,
      collateralBalance: balance?.collateralBalance,
      conditionalBalance: balance?.conditionalBalance,
      price: priceFor(selectedOutcome, side)
    });
    if (value !== null) {
      setSize(formatPresetSize(value));
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="mark">PM</span>
          <div>
            <h1>Polymarket Desk</h1>
            <p>{config?.tradingEnabled ? "LIVE" : "DRY RUN"} / {status}</p>
          </div>
        </div>
        <form className="market-form" onSubmit={loadLatestMarket}>
          <label htmlFor="symbol">Asset</label>
          <select id="symbol" value={marketSymbol} onChange={(event) => setMarketSymbol(event.target.value)}>
            {marketSymbols.map((symbol) => (
              <option key={symbol} value={symbol}>{symbol}</option>
            ))}
          </select>
          <select id="interval" value={marketInterval} onChange={(event) => setMarketInterval(event.target.value as MarketInterval)}>
            <option value="5m">5m</option>
            <option value="15m">15m</option>
          </select>
          <button type="submit" disabled={isLoading}>{isLoading ? "..." : "Refresh"}</button>
        </form>
      </header>

      <section className="price-board">
        <div className="section-head">
          <div>
            <span>Binance / Chainlink</span>
            <h2>Price Stream</h2>
          </div>
          <strong>50ms</strong>
        </div>
        <div className="price-board-body">
          <div className="price-table compact">
            <div className="price-row price-head">
              <span>Symbol</span>
              <span>B Trade</span>
              <span>B Mid</span>
              <span>Chainlink</span>
              <span>Diff</span>
            </div>
            {priceRows.map((row) => (
              <div className="price-row" key={row.symbol}>
                <strong>{row.symbol}</strong>
                <span>
                  {fmt(row.binanceTradePrice, row.symbol === "DOGE" ? 5 : 2)}
                  <small>{ms(row.binanceTradeLagMs)}</small>
                </span>
                <span>
                  {fmt(row.binanceMidPrice, row.symbol === "DOGE" ? 5 : 2)}
                  <small>{ms(row.binanceMidAgeMs)}</small>
                </span>
                <span>
                  {fmt(row.chainlinkPrice, row.symbol === "DOGE" ? 5 : 2)}
                  <small>{ms(row.chainlinkLagMs)} / {ms(row.chainlinkRelayLagMs)}</small>
                </span>
                <span className={(row.diffMidPct ?? 0) >= 0 ? "pos" : "neg"}>{fmt(row.diffMidPct, 4)}%</span>
              </div>
            ))}
          </div>
          <section className="diff-chart" aria-label="Current price trend chart">
            <div className="diff-chart-head">
              <div>
                <span>Current Price Trend</span>
                <strong>{currentTrendPoints.length > 1 ? `${targetSymbol} ${signedUsd(currentMove, targetDigits)}` : "Waiting"}</strong>
              </div>
              <div className="diff-chart-actions">
                <small>{signedUsd(currentTrendRange.min, targetDigits)} / {signedUsd(currentTrendRange.max, targetDigits)}</small>
              </div>
            </div>
            <svg viewBox={`0 0 ${diffChartWidth} ${diffChartHeight}`} role="img">
              {showCurrentZero ? <line className="zero" x1="0" x2={diffChartWidth} y1={currentZeroY} y2={currentZeroY} /> : null}
              <line className="guide" x1="0" x2={diffChartWidth} y1="4" y2="4" />
              <line className="guide" x1="0" x2={diffChartWidth} y1={diffChartHeight / 2} y2={diffChartHeight / 2} />
              <line className="guide" x1="0" x2={diffChartWidth} y1={diffChartHeight - 4} y2={diffChartHeight - 4} />
              {currentTrendPoints.length > 1 ? (
                <path
                  d={linePath(currentTrendPoints, diffChartWidth, diffChartHeight, currentTrendRange)}
                  fill="none"
                  stroke={currentTrendColor}
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
            </svg>
            <div className="diff-legend trend-stats">
              <span>
                <i style={{ background: currentTrendColor }} />
                Now {signedUsd(currentMove, targetDigits)}
              </span>
              <span>Start {signedUsd(firstTrendPoint, targetDigits)}</span>
              <span>Samples {currentTrendPoints.length}</span>
            </div>
          </section>
        </div>
      </section>

      <section className="trade-layout">
        <aside className="trade-panel">
          <div className="market-summary">
            {market?.image ? <img src={market.image} alt="" /> : <span className="empty-mark">PM</span>}
            <div>
              <span>{market?.slug || "No market"}</span>
              <h2>{market?.question || "Order Book"}</h2>
            </div>
          </div>

          <div className="price-target">
            <div>
              <span>Price To Beat</span>
              <strong title={priceToBeatStatus}>{priceToBeat ? usd(priceToBeat.openPrice, targetDigits) : priceToBeatStatus}</strong>
            </div>
            <div>
              <span>Current Price</span>
              <strong
                className={currentMove === null ? "" : currentMove >= 0 ? "pos" : "neg"}
                title={
                  chainlinkReferencePrice === null
                    ? priceToBeatStatus
                    : `Chainlink ${usd(chainlinkReferencePrice, targetDigits)}`
                }
              >
                {signedUsd(currentMove, targetDigits)}
              </strong>
            </div>
          </div>

          <div className="prediction-panel">
            <div className="prediction-title">
              <span>Prediction</span>
              <strong className={predictionClass}>
                {binancePrediction ? `${binancePrediction.signal} ${pct(predictionConfidence)}` : "Warming"}
              </strong>
            </div>
            <div className="prediction-grid">
              <span>
                Move
                <strong className={predictionClass}>{signedUsd(binancePrediction?.distance, targetDigits)}</strong>
              </span>
              <span>
                Binance
                <strong>{usd(binancePrediction?.binancePrice, targetDigits)}</strong>
              </span>
              <span>
                Micro
                <strong>{usd(binancePrediction?.microPrice, targetDigits)}</strong>
              </span>
              <span>
                Vol/sqrt
                <strong>{usd(binancePrediction?.volPerSqrtSecondUsd, targetDigits)}</strong>
              </span>
              <span>
                P Up
                <strong>{pct(binancePrediction?.upProbability, 1)}</strong>
              </span>
              <span>
                Time
                <strong>{secondsLabel(binancePrediction?.secondsToExpiry ?? secondsToExpiry)}</strong>
              </span>
              <span title="P Up - Up ask">
                Buy Up Edge
                <strong
                  className={
                    binancePrediction?.edgeUp === null || binancePrediction?.edgeUp === undefined
                      ? ""
                      : binancePrediction.edgeUp >= 0
                        ? "pos"
                        : "neg"
                  }
                >
                  {signedDecimal(binancePrediction?.edgeUp)}
                </strong>
              </span>
              <span title="P Down - Down ask">
                Buy Down Edge
                <strong
                  className={
                    binancePrediction?.edgeDown === null || binancePrediction?.edgeDown === undefined
                      ? ""
                      : binancePrediction.edgeDown >= 0
                        ? "pos"
                        : "neg"
                  }
                >
                  {signedDecimal(binancePrediction?.edgeDown)}
                </strong>
              </span>
              <span>
                Samples
                <strong>{binanceDirectionSamples.length}</strong>
              </span>
            </div>
          </div>

          <div className="outcome-strip">
            <nav className="tabs">
              {outcomes.map((outcome) => (
                <button
                  key={outcome.assetId}
                  className={outcome.assetId === selectedOutcome?.assetId ? "active" : ""}
                  onClick={() => setSelectedAssetId(outcome.assetId)}
                >
                  {outcome.name}
                  <strong>{fmt(books[outcome.assetId]?.bestBid)} / {fmt(books[outcome.assetId]?.bestAsk)}</strong>
                </button>
              ))}
            </nav>
            <div
              className={`market-countdown ${marketCountdown.urgent ? "urgent" : ""} ${marketCountdown.done ? "done" : ""}`}
              title={market?.endDate ? `Ends ${shortTime(market.endDate)}` : "No end time"}
              aria-label="Market countdown"
            >
              <strong>{marketCountdown.label}</strong>
            </div>
          </div>

        </aside>

        <section className="book-panel">
          <div className="book-depth-grid">
            {bookColumns.map(({ outcome, book, depth: columnDepth }) => (
              <div
                className={`book-depth outcome-depth ${outcome.assetId === selectedOutcome?.assetId ? "active" : ""}`}
                key={outcome.assetId}
              >
                <div className="book-stats">
                  <div>
                    <span>Bid</span>
                    <strong>{fmt(book?.bestBid)}</strong>
                  </div>
                  <div>
                    <span>Ask</span>
                    <strong>{fmt(book?.bestAsk)}</strong>
                  </div>
                  <div>
                    <span>Spread</span>
                    <strong>{fmt(book?.spread)}</strong>
                  </div>
                  <div>
                    <span>Feed</span>
                    <strong title={book ? `Book time age ${ms(Math.max(0, now - book.updatedAt))}` : bookWsStatus}>
                      {book
                        ? `${bookWsStatus} ${ms(Math.max(0, now - (book.receivedAt ?? lastBookReceivedAt ?? now)))}`
                        : bookWsStatus}
                    </strong>
                  </div>
                </div>

                <div className="book-head">
                  <span>Price</span>
                  <span>Size</span>
                  <span>Total</span>
                </div>
                <div className="levels asks">
                  {columnDepth.asks.map((level, index) => (
                    <button
                      key={`${outcome.assetId}-ask-${level.price}`}
                      className="level"
                      onClick={() => pickBookLevel(outcome, level)}
                    >
                      <span>{fmt(level.price)}</span>
                      <span>{compact(level.size)}</span>
                      <span>{compact(total(columnDepth.asks, index))}</span>
                    </button>
                  ))}
                </div>
                <button className="midline" onClick={() => setSelectedAssetId(outcome.assetId)}>
                  <strong>{outcome.name}</strong>
                  <span>{fmt(book?.lastTrade?.price)}</span>
                </button>
                <div className="levels bids">
                  {columnDepth.bids.map((level, index) => (
                    <button
                      key={`${outcome.assetId}-bid-${level.price}`}
                      className="level"
                      onClick={() => pickBookLevel(outcome, level)}
                    >
                      <span>{fmt(level.price)}</span>
                      <span>{compact(level.size)}</span>
                      <span>{compact(total(columnDepth.bids, index))}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {bookColumns.length === 0 ? <div className="empty-state">No market loaded</div> : null}
          </div>

          <aside className="book-trade">
            <div className="trade-controls">
              <div className="segmented">
                <button className={orderKind === "market" ? "active" : ""} onClick={() => setKind("market")}>
                  Market
                </button>
                <button className={orderKind === "limit" ? "active" : ""} onClick={() => setKind("limit")}>
                  Limit
                </button>
              </div>
              {orderKind === "limit" ? (
                <div className="segmented limit-price-mode" aria-label="Limit price mode">
                  <button className={limitPriceMode === "best" ? "active" : ""} onClick={useBestLimitPrice}>
                    Best
                  </button>
                  <button className={limitPriceMode === "custom" ? "active" : ""} onClick={() => setLimitPriceMode("custom")}>
                    Custom
                  </button>
                </div>
              ) : null}
              <div className="inputs">
                <label>
                  Price
                  <input value={price} onChange={(event) => updateManualPrice(event.target.value)} inputMode="decimal" />
                </label>
                <label>
                  <span className="field-title">
                    <span>Size</span>
                    <span>{isLoadingBalance ? "..." : balanceStatus}</span>
                  </span>
                  <input value={size} onChange={(event) => setSize(event.target.value)} inputMode="decimal" />
                </label>
                <div className="size-presets" aria-label="Size presets">
                  <span>Buy</span>
                  {sizePresetPercents.map((percent) => (
                    <button
                      key={`buy-${percent}`}
                      type="button"
                      disabled={buyPresetDisabled}
                      onClick={() => applySizePreset("BUY", percent)}
                    >
                      {Math.round(percent * 100)}%
                    </button>
                  ))}
                  <span>Sell</span>
                  {sizePresetPercents.map((percent) => (
                    <button
                      key={`sell-${percent}`}
                      type="button"
                      disabled={sellPresetDisabled}
                      onClick={() => applySizePreset("SELL", percent)}
                    >
                      {Math.round(percent * 100)}%
                    </button>
                  ))}
                </div>
                <label>
                  Type
                  <select value={orderType} onChange={(event) => setOrderType(event.target.value as OrderType)}>
                    {orderKind === "market" ? (
                      <>
                        <option value="FAK">FAK</option>
                        <option value="FOK">FOK</option>
                      </>
                    ) : (
                      <>
                        <option value="GTC">GTC</option>
                        <option value="GTD">GTD</option>
                      </>
                    )}
                  </select>
                </label>
              </div>
            </div>

            <div className="quick">
              {outcomes.length === 0 ? <div className="empty-state">{isLoading ? "Loading latest market" : "No market loaded"}</div> : null}
              {outcomes.slice(0, 2).map((outcome) => (
                <div className="quick-row" key={outcome.assetId}>
                  <button className="buy" disabled={quickDisabled} onClick={() => submitTrade(outcome, "BUY")}>
                    Buy {outcome.name} @ {fmt(priceFor(outcome, "BUY"))}
                  </button>
                  <button className="sell" disabled={quickDisabled} onClick={() => submitTrade(outcome, "SELL")}>
                    Sell {outcome.name} @ {fmt(priceFor(outcome, "SELL"))}
                  </button>
                </div>
              ))}
            </div>
          </aside>
        </section>

        <section className="positions-panel">
          <div className="mini-head">
            <div>
              <span>{positions?.source === "clob_local" ? "CLOB Local" : "PolyEdge"}</span>
              <h3>Positions</h3>
            </div>
            <button onClick={() => void loadPositions()} disabled={isLoadingPositions}>
              {isLoadingPositions ? "..." : "Refresh"}
            </button>
          </div>
          <p className="muted">{positionsStatus}</p>
          <div className="positions-list">
            {(positions?.positions ?? []).slice(0, 8).map((position) => {
              const marked = markPositionToMarket(position, books);
              const pnlClass = marked.pnlUsdc >= 0 ? "pos" : "neg";
              return (
                <article className="position-item" key={position.marketId}>
                  <strong>{position.question}</strong>
                  <div className="position-metrics">
                    <span className={pnlClass} title={marked.available ? "Live bid mark" : "PolyEdge PNL"}>
                      {money(marked.pnlUsdc)}
                    </span>
                    <span title={marked.available ? "Live ROI" : "PolyEdge ROI"}>{fmt(marked.roiPct, 2)}%</span>
                    <span title={marked.available ? "Marked value" : "PolyEdge volume"}>
                      {money(marked.valueUsdc ?? position.volumeUsdc)}
                    </span>
                  </div>
                  <small>
                    {positions?.source === "clob_local" ? "Local" : marked.available ? "Live" : "PolyEdge"} / {shortTime(position.lastTradeAt)}
                    {position.ordersError ? ` / Orders ${position.ordersError}` : ""}
                  </small>
                </article>
              );
            })}
            {positions?.enabled && positions.positions.length === 0 ? (
              <div className="empty-state">No active positions</div>
            ) : null}
          </div>
        </section>

        <section className="response">
          <div className="panel-title">Last trade response</div>
          <div className={`receipt receipt-${lastTradeReceipt.variant}`}>
            <div className="receipt-head">
              <strong>{lastTradeReceipt.title}</strong>
              {lastTradeReceipt.badge ? <span>{lastTradeReceipt.badge}</span> : null}
            </div>
            {lastTradeReceipt.rows.length ? (
              <div className="receipt-grid">
                {lastTradeReceipt.rows.map((row) => (
                  <div className="receipt-row" key={`${row.label}-${row.value}`}>
                    <span>{row.label}</span>
                    <strong className={row.tone ? `receipt-${row.tone}` : ""}>{row.value}</strong>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">No trade submitted</div>
            )}
            {lastTradeReceipt.raw && lastTradeReceipt.raw.startsWith("{") ? (
              <details className="raw-response">
                <summary>Raw</summary>
                <pre>{lastTradeReceipt.raw}</pre>
              </details>
            ) : null}
          </div>
          <div className="orders-box">
            <div className="mini-head">
              <div>
                <span>CLOB</span>
                <h3>Open Orders</h3>
              </div>
              <button onClick={() => void loadOpenOrders()} disabled={isLoadingOpenOrders || !market?.conditionId}>
                {isLoadingOpenOrders ? "..." : "Refresh"}
              </button>
            </div>
            <p className="muted">{openOrdersStatus}</p>
            <div className="orders-list">
              {(openOrders?.orders ?? []).map((order) => (
                <article className="order-item" key={order.id}>
                  <div>
                    <strong>{order.side} {order.outcome} @ {fmt(order.price)}</strong>
                    <small>{order.orderType} / {order.status}</small>
                  </div>
                  <div className="order-metrics">
                    <span>Left {compact(order.remainingSize)}</span>
                    <span>Orig {compact(order.originalSize)}</span>
                  </div>
                  <button onClick={() => void cancelOpenOrder(order.id)} disabled={cancelingOrderId === order.id}>
                    {cancelingOrderId === order.id ? "..." : "Cancel"}
                  </button>
                </article>
              ))}
              {openOrders?.enabled && openOrders.orders.length === 0 ? (
                <div className="empty-state">No open orders on this market</div>
              ) : null}
            </div>
          </div>
        </section>
      </section>
    </main>
  );
}

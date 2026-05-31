export interface PolyEdgeConfig {
  apiKey: string;
  traderAddress: string;
  host: string;
}

export interface PositionView {
  marketId: string;
  question: string;
  tags: string[];
  pnlUsdc: number;
  roiPct: number;
  volumeUsdc: number;
  lastTradeAt: string;
  exposures: PositionExposure[];
  ordersError?: string;
}

export interface PositionExposure {
  tokenId: string;
  outcome: string;
  shares: number;
  costUsdc: number;
  proceedsUsdc: number;
  netCostUsdc: number;
}

export interface PositionsResponse {
  enabled: boolean;
  reason?: "missing_api_key" | "missing_trader_address";
  positions: PositionView[];
  totalCount: number;
}

type Fetcher = typeof fetch;
const activePositionGraceMs = 90_000;

function microUsdc(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1_000_000 : 0;
}

function microUnits(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1_000_000 : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function timestampMs(value: unknown): number | null {
  const parsed = Date.parse(stringValue(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function marketStillTradeRelevant(market: Record<string, unknown>, nowMs: number): boolean {
  if (stringValue(market.resolved_at).trim()) {
    return false;
  }

  const endDateMs = timestampMs(market.end_date ?? market.endDate);
  return endDateMs === null || endDateMs + activePositionGraceMs >= nowMs;
}

async function responseMessage(response: Response): Promise<string> {
  const fallback = response.statusText || "Unknown error";

  try {
    const payload = (await response.json()) as unknown;
    const record = asRecord(payload);
    return stringValue(record.message || record.error) || fallback;
  } catch {
    return fallback;
  }
}

export function normalizeMarketOrdersPayload(payload: unknown): PositionExposure[] {
  const record = asRecord(payload);
  const orders = Array.isArray(record.orders) ? record.orders : [];
  const exposures = new Map<string, PositionExposure>();

  for (const item of orders) {
    const order = asRecord(item);
    const tokenId = stringValue(order.token_id);
    if (!tokenId) {
      continue;
    }

    const current = exposures.get(tokenId) ?? {
      tokenId,
      outcome: stringValue(order.outcome),
      shares: 0,
      costUsdc: 0,
      proceedsUsdc: 0,
      netCostUsdc: 0
    };
    const shares = microUnits(order.shares);
    const usdc = microUsdc(order.usdc);

    if (stringValue(order.side).toUpperCase() === "SELL") {
      current.shares -= shares;
      current.proceedsUsdc += usdc;
    } else {
      current.shares += shares;
      current.costUsdc += usdc;
    }
    current.netCostUsdc = current.costUsdc - current.proceedsUsdc;
    exposures.set(tokenId, current);
  }

  return [...exposures.values()].filter((exposure) => Math.abs(exposure.shares) > 0.000001);
}

export function normalizePositionsPayload(
  payload: unknown,
  options: { nowMs?: number } = {}
): Omit<PositionsResponse, "enabled" | "reason"> {
  const record = asRecord(payload);
  const history = Array.isArray(record.history) ? record.history : [];
  const nowMs = options.nowMs ?? Date.now();

  return {
    totalCount: Number(record.total_count ?? history.length) || 0,
    positions: history
      .flatMap((item) => {
        const entry = asRecord(item);
        const market = asRecord(entry.market);
        const position = {
          marketId: stringValue(market.id),
          question: stringValue(market.question),
          tags: stringArray(market.tags),
          pnlUsdc: microUsdc(entry.pnl),
          roiPct: Number(entry.roi) || 0,
          volumeUsdc: microUsdc(entry.volume),
          lastTradeAt: stringValue(entry.last_trade_at),
          exposures: []
        };

        return position.marketId && position.question && marketStillTradeRelevant(market, nowMs) ? [position] : [];
      })
  };
}

async function enrichPositionWithOrders(
  position: PositionView,
  config: PolyEdgeConfig,
  fetcher: Fetcher
): Promise<PositionView> {
  const host = config.host.replace(/\/$/, "");
  const address = encodeURIComponent(config.traderAddress.trim());
  const marketId = encodeURIComponent(position.marketId);

  try {
    const response = await fetcher(`${host}/v1/traders/${address}/markets/${marketId}/orders`, {
      cache: "no-store",
      headers: {
        "X-PolyEdge-Key": config.apiKey.trim()
      }
    });

    if (!response.ok) {
      return { ...position, ordersError: `${response.status} ${await responseMessage(response)}` };
    }

    return {
      ...position,
      exposures: normalizeMarketOrdersPayload(await response.json())
    };
  } catch (error) {
    return { ...position, ordersError: error instanceof Error ? error.message : "Failed to load market orders" };
  }
}

export async function fetchPolyEdgePositions(config: PolyEdgeConfig, fetcher: Fetcher = fetch): Promise<PositionsResponse> {
  if (!config.apiKey.trim()) {
    return { enabled: false, reason: "missing_api_key", positions: [], totalCount: 0 };
  }

  if (!config.traderAddress.trim()) {
    return { enabled: false, reason: "missing_trader_address", positions: [], totalCount: 0 };
  }

  const host = config.host.replace(/\/$/, "");
  const address = encodeURIComponent(config.traderAddress.trim());
  const response = await fetcher(`${host}/v1/traders/${address}/markets?limit=20&is_active=true`, {
    cache: "no-store",
    headers: {
      "X-PolyEdge-Key": config.apiKey.trim()
    }
  });

  if (!response.ok) {
    const message = await responseMessage(response);
    if (response.status === 401) {
      throw new Error(
        `PolyEdge unauthorized (401): ${message}. Check that POLYEDGE_API_KEY is valid and active; it must be sent as X-PolyEdge-Key.`
      );
    }
    throw new Error(`PolyEdge positions request failed: ${response.status} ${message}`);
  }

  const positions = normalizePositionsPayload(await response.json());
  const enrichedPositions = await Promise.all(
    positions.positions.map((position) => enrichPositionWithOrders(position, config, fetcher))
  );

  return {
    enabled: true,
    totalCount: positions.totalCount,
    positions: enrichedPositions
  };
}

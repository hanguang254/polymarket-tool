export interface CurrentPricePoint {
  t: number;
  value: number;
}

export interface CurrentPriceTrend {
  key: string;
  points: CurrentPricePoint[];
}

export interface CurrentPriceRange {
  min: number;
  max: number;
}

export function appendCurrentPriceTrend(
  history: CurrentPriceTrend,
  key: string | null | undefined,
  value: number | null | undefined,
  nowMs: number,
  maxPoints = 600,
  sampleMs = 1_000
): CurrentPriceTrend {
  const nextKey = key ?? "";
  const base = history.key === nextKey ? history : { key: nextKey, points: [] };

  if (!nextKey || value === null || value === undefined || Number.isNaN(value)) {
    return base;
  }

  const last = base.points[base.points.length - 1];
  if (last && nowMs - last.t < sampleMs) {
    return base;
  }

  return {
    key: nextKey,
    points: [...base.points, { t: nowMs, value }].slice(-maxPoints)
  };
}

export function currentPriceRange(points: CurrentPricePoint[], minSpan = 1): CurrentPriceRange {
  const values = points.map((point) => point.value).filter(Number.isFinite);
  if (!values.length) {
    return { min: -minSpan / 2, max: minSpan / 2 };
  }

  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const midpoint = (rawMin + rawMax) / 2;
  const span = Math.max(rawMax - rawMin, minSpan);
  const padding = span * 0.1;
  const halfSpan = span / 2;

  return {
    min: midpoint - halfSpan - padding,
    max: midpoint + halfSpan + padding
  };
}

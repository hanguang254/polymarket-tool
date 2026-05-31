export interface DiffSourceRow {
  symbol: string;
  diffMidPct: number | null;
}

export interface DiffPoint {
  t: number;
  value: number;
}

export type DiffHistory = Record<string, DiffPoint[]>;

export interface DiffRange {
  min: number;
  max: number;
}

export interface DiffRangeOptions {
  includeZero?: boolean;
  minSpan?: number;
}

export function appendDiffHistory(
  history: DiffHistory,
  rows: DiffSourceRow[],
  nowMs: number,
  maxPoints = 240,
  sampleMs = 250
): DiffHistory {
  let changed = false;
  const next: DiffHistory = { ...history };

  for (const row of rows) {
    if (row.diffMidPct === null || row.diffMidPct === undefined || Number.isNaN(row.diffMidPct)) {
      continue;
    }

    const current = history[row.symbol] ?? [];
    const last = current[current.length - 1];
    if (last && nowMs - last.t < sampleMs) {
      continue;
    }

    next[row.symbol] = [...current, { t: nowMs, value: row.diffMidPct }].slice(-maxPoints);
    changed = true;
  }

  return changed ? next : history;
}

export function diffRange(history: DiffHistory, options: DiffRangeOptions = {}): DiffRange {
  const values = Object.values(history).flat().map((point) => point.value).filter(Number.isFinite);
  if (!values.length) {
    return { min: -0.1, max: 0.1 };
  }

  const rawMin = options.includeZero ? Math.min(0, ...values) : Math.min(...values);
  const rawMax = options.includeZero ? Math.max(0, ...values) : Math.max(...values);
  const minSpan = options.minSpan ?? 0.01;
  const midpoint = (rawMin + rawMax) / 2;
  const span = Math.max(rawMax - rawMin, minSpan);
  const padding = span * 0.1;
  const halfSpan = span / 2;

  return {
    min: midpoint - halfSpan - padding,
    max: midpoint + halfSpan + padding
  };
}

export function filterDiffHistory(history: DiffHistory, hiddenSymbols: Iterable<string>): DiffHistory {
  const hidden = new Set([...hiddenSymbols].map((symbol) => symbol.toUpperCase()));
  return Object.fromEntries(Object.entries(history).filter(([symbol]) => !hidden.has(symbol.toUpperCase())));
}

export function pointY(value: number, height: number, range: DiffRange, padding = 4): number {
  const span = range.max - range.min || 1;
  const innerHeight = Math.max(1, height - padding * 2);
  return padding + ((range.max - value) / span) * innerHeight;
}

export function linePath(points: DiffPoint[], width: number, height: number, range: DiffRange): string {
  if (!points.length) {
    return "";
  }

  const first = points[0];
  const last = points[points.length - 1];
  const timeSpan = Math.max(1, last.t - first.t);

  return points
    .map((point, index) => {
      const x = ((point.t - first.t) / timeSpan) * width;
      const y = pointY(point.value, height, range);
      return `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

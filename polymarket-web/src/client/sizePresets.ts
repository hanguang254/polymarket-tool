export type PresetSide = "BUY" | "SELL";
export type PresetOrderKind = "market" | "limit";

const fullBalanceBuffer = 0.995;

export interface PresetSizeInput {
  side: PresetSide;
  orderKind: PresetOrderKind;
  percent: number;
  collateralBalance: number | null | undefined;
  conditionalBalance: number | null | undefined;
  price: number;
}

function finitePositive(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) && value > 0 ? value : null;
}

function balancePortion(balance: number, percent: number): number {
  const capped = Math.min(1, Math.max(0, percent));
  const value = balance * capped;
  return capped >= 1 ? value * fullBalanceBuffer : value;
}

export function presetSizeValue(input: PresetSizeInput): number | null {
  if (input.side === "SELL") {
    const tokenBalance = finitePositive(input.conditionalBalance);
    return tokenBalance === null ? null : balancePortion(tokenBalance, input.percent);
  }

  const collateralBalance = finitePositive(input.collateralBalance);
  if (collateralBalance === null) {
    return null;
  }

  const budget = balancePortion(collateralBalance, input.percent);
  if (input.orderKind === "market") {
    return budget;
  }

  return Number.isFinite(input.price) && input.price > 0 ? budget / input.price : null;
}

export function formatPresetSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "";
  }

  const fixed = value >= 10 ? value.toFixed(2) : value >= 1 ? value.toFixed(4) : value.toFixed(6);
  return fixed.replace(/\.?0+$/, "");
}

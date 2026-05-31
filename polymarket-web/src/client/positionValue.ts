export interface PositionExposureView {
  tokenId: string;
  outcome: string;
  shares: number;
  costUsdc: number;
  proceedsUsdc: number;
  netCostUsdc: number;
}

export interface PositionForMark {
  pnlUsdc: number;
  roiPct: number;
  exposures: PositionExposureView[];
}

export interface PositionQuote {
  bestBid: number | null;
  lastTrade?: {
    price: number;
  };
}

export interface MarkedPosition {
  available: boolean;
  pnlUsdc: number;
  roiPct: number;
  valueUsdc: number | null;
  costUsdc: number | null;
}

export function markPositionToMarket(
  position: PositionForMark,
  quotes: Record<string, PositionQuote | undefined>
): MarkedPosition {
  let valueUsdc = 0;
  let costUsdc = 0;
  let pricedExposureCount = 0;

  for (const exposure of position.exposures) {
    if (exposure.shares <= 0) {
      continue;
    }

    const quote = quotes[exposure.tokenId];
    const markPrice = quote?.bestBid ?? quote?.lastTrade?.price ?? null;
    if (markPrice === null || markPrice === undefined) {
      continue;
    }

    valueUsdc += exposure.shares * markPrice;
    costUsdc += exposure.costUsdc;
    pricedExposureCount += 1;
  }

  if (!pricedExposureCount || costUsdc <= 0) {
    return {
      available: false,
      pnlUsdc: position.pnlUsdc,
      roiPct: position.roiPct,
      valueUsdc: null,
      costUsdc: null
    };
  }

  const proceedsUsdc = position.exposures.reduce((total, exposure) => total + exposure.proceedsUsdc, 0);
  const pnlUsdc = valueUsdc + proceedsUsdc - costUsdc;
  return {
    available: true,
    pnlUsdc,
    roiPct: (pnlUsdc / costUsdc) * 100,
    valueUsdc,
    costUsdc
  };
}

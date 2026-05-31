export function priceMoveFromTarget(referencePrice: number | null | undefined, targetPrice: number | null | undefined): number | null {
  if (referencePrice === null || referencePrice === undefined || targetPrice === null || targetPrice === undefined) {
    return null;
  }

  return referencePrice - targetPrice;
}

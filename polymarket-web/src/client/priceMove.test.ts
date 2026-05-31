import { describe, expect, test } from "vitest";
import { priceMoveFromTarget } from "./priceMove.js";

describe("priceMoveFromTarget", () => {
  test("subtracts the price to beat from the selected reference price", () => {
    expect(priceMoveFromTarget(74082.96, 74070.19)).toBeCloseTo(12.77);
  });

  test("returns null when the selected reference price is unavailable", () => {
    expect(priceMoveFromTarget(null, 74070.19)).toBeNull();
  });
});

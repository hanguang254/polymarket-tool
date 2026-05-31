import { describe, expect, test } from "vitest";
import { depthRowsForBook, outcomeBookColumns } from "./bookDepth.js";

const up = { name: "Up", assetId: "up-token" };
const down = { name: "Down", assetId: "down-token" };

describe("depthRowsForBook", () => {
  test("keeps closest asks nearest the midline and top bids first", () => {
    const depth = depthRowsForBook({
      asks: [
        { price: 0.51, size: 10 },
        { price: 0.52, size: 20 },
        { price: 0.53, size: 30 }
      ],
      bids: [
        { price: 0.5, size: 11 },
        { price: 0.49, size: 22 },
        { price: 0.48, size: 33 }
      ]
    }, 2);

    expect(depth.asks.map((level) => level.price)).toEqual([0.52, 0.51]);
    expect(depth.bids.map((level) => level.price)).toEqual([0.5, 0.49]);
  });
});

describe("outcomeBookColumns", () => {
  test("returns one column per outcome with its own book", () => {
    const columns = outcomeBookColumns([up, down], {
      "up-token": {
        asks: [{ price: 0.79, size: 1 }],
        bids: [{ price: 0.78, size: 2 }]
      },
      "down-token": {
        asks: [{ price: 0.22, size: 3 }],
        bids: [{ price: 0.21, size: 4 }]
      }
    });

    expect(columns).toHaveLength(2);
    expect(columns[0].outcome.name).toBe("Up");
    expect(columns[0].depth.asks[0].price).toBe(0.79);
    expect(columns[1].outcome.name).toBe("Down");
    expect(columns[1].depth.bids[0].price).toBe(0.21);
  });
});

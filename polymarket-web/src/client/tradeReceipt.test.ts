import { describe, expect, test } from "vitest";
import { formatTradeReceipt, shortId } from "./tradeReceipt.js";

describe("shortId", () => {
  test("keeps hashes readable without filling the panel", () => {
    expect(shortId("0x012b5ebe2bf0c14a0f2e27838256301b1ee54ef21fc4a512444614384736be7")).toBe(
      "0x012b5e...736be7"
    );
  });
});

describe("formatTradeReceipt", () => {
  test("turns a submitted CLOB response into display rows", () => {
    const receipt = formatTradeReceipt({
      status: "submitted",
      assetId: "65788930853939625319619363729535655741723080694607093344673533724167960130316",
      outcome: "Down",
      side: "SELL",
      orderKind: "limit",
      orderType: "GTC",
      price: 0.75,
      size: 10,
      submittedAt: "2026-05-31T04:20:00.000Z",
      response: {
        errorMsg: "",
        orderID: "0x012b5ebe2bf0c14a0f2e27838256301b1ee54ef21fc4a512444614384736be7",
        takingAmount: "",
        makingAmount: "",
        status: "live",
        success: true
      }
    });

    expect(receipt.variant).toBe("success");
    expect(receipt.title).toBe("SELL Down");
    expect(receipt.badge).toBe("live");
    expect(receipt.rows).toEqual(
      expect.arrayContaining([
        { label: "Order", value: "0x012b5e...736be7", tone: "mono" },
        { label: "Type", value: "limit / GTC" },
        { label: "Price", value: "0.750" },
        { label: "Size", value: "10" }
      ])
    );
  });

  test("keeps failed trade errors visible", () => {
    const receipt = formatTradeReceipt("No URL was provided to the Transport.");

    expect(receipt.variant).toBe("error");
    expect(receipt.title).toBe("Trade failed");
    expect(receipt.rows).toEqual([{ label: "Error", value: "No URL was provided to the Transport." }]);
  });
});

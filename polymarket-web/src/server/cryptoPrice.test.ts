import { describe, expect, test } from "vitest";
import { fetchCryptoPriceToBeat, parseCryptoPriceSlug, priceDisplayDecimals } from "./cryptoPrice.js";

describe("cryptoPrice", () => {
  test("parses up/down slugs into the official crypto price request", () => {
    expect(parseCryptoPriceSlug("btc-updown-5m-1780194000")).toEqual({
      symbol: "BTC",
      variant: "fiveminute",
      eventStartTime: "2026-05-31T02:20:00Z",
      decimals: 2
    });

    expect(parseCryptoPriceSlug("xrp-updown-15m-1779219300")).toMatchObject({
      symbol: "XRP",
      variant: "fifteenminute",
      decimals: 4
    });
  });

  test("keeps display precision aligned with Polymarket crypto pages", () => {
    expect(priceDisplayDecimals("BTC")).toBe(2);
    expect(priceDisplayDecimals("ETH")).toBe(2);
    expect(priceDisplayDecimals("SOL")).toBe(2);
    expect(priceDisplayDecimals("BNB")).toBe(4);
    expect(priceDisplayDecimals("XRP")).toBe(4);
    expect(priceDisplayDecimals("DOGE")).toBe(6);
  });

  test("fetches and normalizes the official price-to-beat payload", async () => {
    const urls: string[] = [];
    const result = await fetchCryptoPriceToBeat("doge-updown-5m-1778949600", {
      host: "https://polymarket.com",
      fetcher: async (url) => {
        urls.push(url);
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              openPrice: 0.109883,
              closePrice: 0.109499,
              timestamp: 1_778_949_899_999,
              completed: true,
              incomplete: false,
              cached: true
            };
          }
        };
      }
    });

    expect(urls[0]).toBe(
      "https://polymarket.com/api/crypto/crypto-price?symbol=DOGE&variant=fiveminute&eventStartTime=2026-05-16T16%3A40%3A00Z"
    );
    expect(result).toMatchObject({
      symbol: "DOGE",
      slug: "doge-updown-5m-1778949600",
      openPrice: 0.109883,
      closePrice: 0.109499,
      decimals: 6
    });
  });
});

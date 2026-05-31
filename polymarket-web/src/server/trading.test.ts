import { describe, expect, test, vi } from "vitest";
import { createPolymarketSigner, createTradeService, normalizePrivateKey, parseTradeRequest, type TradeExecutor } from "./trading.js";

const baseRequest = {
  assetId: "123456789",
  outcome: "Up",
  side: "BUY",
  orderKind: "market",
  orderType: "FAK",
  price: 0.61,
  size: 5
} as const;

describe("parseTradeRequest", () => {
  test("rejects invalid price and size before any signing path", () => {
    expect(() => parseTradeRequest({ ...baseRequest, price: 1.2 })).toThrow(/price/i);
    expect(() => parseTradeRequest({ ...baseRequest, size: 0 })).toThrow(/size/i);
  });
});

describe("normalizePrivateKey", () => {
  test("adds 0x prefix when users store the private key without it", () => {
    expect(normalizePrivateKey("abc123")).toBe("0xabc123");
    expect(normalizePrivateKey("0xabc123")).toBe("0xabc123");
  });
});

describe("createTradeService", () => {
  test("returns dry-run results without calling the executor when trading is disabled", async () => {
    const executor: TradeExecutor = {
      placeOrder: vi.fn()
    };

    const service = createTradeService(
      {
        tradingEnabled: false,
        clobHost: "https://clob.polymarket.com",
        chainId: 137,
        rpcUrl: "https://polygon-rpc.com",
        privateKey: "",
        funderAddress: "",
        signatureType: 0
      },
      executor
    );

    await expect(service.submit(baseRequest)).resolves.toMatchObject({
      status: "dry_run",
      side: "BUY",
      outcome: "Up",
      assetId: "123456789"
    });
    expect(executor.placeOrder).not.toHaveBeenCalled();
  });

  test("requires PRIVATE_KEY before live trading can sign orders", async () => {
    const service = createTradeService({
      tradingEnabled: true,
      clobHost: "https://clob.polymarket.com",
      chainId: 137,
      rpcUrl: "https://polygon-rpc.com",
      privateKey: "",
      funderAddress: "0x0000000000000000000000000000000000000001",
      signatureType: 3
    });

    await expect(service.submit(baseRequest)).rejects.toThrow(/PRIVATE_KEY/);
  });

  test("requires an RPC URL before live trading creates a viem transport", async () => {
    const service = createTradeService({
      tradingEnabled: true,
      clobHost: "https://clob.polymarket.com",
      chainId: 137,
      rpcUrl: "",
      privateKey: "0x0000000000000000000000000000000000000000000000000000000000000001",
      funderAddress: "0x0000000000000000000000000000000000000001",
      signatureType: 3
    });

    await expect(service.submit(baseRequest)).rejects.toThrow(/POLYGON_RPC_URL|RPC_URL/);
  });
});

describe("createPolymarketSigner", () => {
  test("creates a signer with an explicit RPC URL for viem transports", async () => {
    const signer = createPolymarketSigner({
      chainId: 137,
      rpcUrl: "https://polygon-rpc.com",
      privateKey: "0x0000000000000000000000000000000000000000000000000000000000000001"
    });

    await expect(
      signer.signTypedData({
        account: signer.account!,
        domain: { name: "ClobAuthDomain", version: "1", chainId: 137 },
        types: { ClobAuth: [{ name: "message", type: "string" }] },
        primaryType: "ClobAuth",
        message: { message: "ok" }
      })
    ).resolves.toMatch(/^0x/);
  });
});

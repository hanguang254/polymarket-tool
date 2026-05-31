import { describe, expect, test, vi } from "vitest";
import { AssetType, type BalanceAllowanceParams, type BalanceAllowanceResponse } from "@polymarket/clob-client-v2";
import { createBalanceService, normalizeRawTokenBalance, type BalanceExecutor } from "./balance.js";
import type { TradingConfig } from "./trading.js";

const config: TradingConfig = {
  tradingEnabled: true,
  clobHost: "https://clob.polymarket.com",
  chainId: 137,
  rpcUrl: "https://polygon-rpc.com",
  privateKey: "0x0000000000000000000000000000000000000000000000000000000000000001",
  funderAddress: "0x0000000000000000000000000000000000000001",
  signatureType: 3
};

describe("normalizeRawTokenBalance", () => {
  test("converts 6-decimal CLOB balances to decimal units", () => {
    expect(normalizeRawTokenBalance("123456789")).toBe(123.456789);
    expect(normalizeRawTokenBalance("5000000")).toBe(5);
  });

  test("returns null for invalid balance strings", () => {
    expect(normalizeRawTokenBalance("")).toBeNull();
    expect(normalizeRawTokenBalance("nope")).toBeNull();
  });
});

describe("createBalanceService", () => {
  test("returns disabled payloads when trading is not configured", async () => {
    const service = createBalanceService({ ...config, tradingEnabled: false });

    await expect(service.snapshot({ assetId: "token-1" })).resolves.toEqual({
      enabled: false,
      reason: "trading_disabled",
      collateralBalance: null,
      conditionalBalance: null
    });
  });

  test("queries collateral and selected conditional token balances", async () => {
    const calls: BalanceAllowanceParams[] = [];
    const executor: BalanceExecutor = {
      getBalanceAllowance: vi.fn(async (params) => {
        calls.push(params);
        const balance = params.asset_type === AssetType.COLLATERAL ? "25000000" : "7500000";
        return { balance, allowances: {} } satisfies BalanceAllowanceResponse;
      }),
      updateBalanceAllowance: vi.fn()
    };
    const service = createBalanceService(config, executor);

    await expect(service.snapshot({ assetId: "token-1" })).resolves.toMatchObject({
      enabled: true,
      collateralBalance: 25,
      conditionalBalance: 7.5
    });
    expect(calls).toEqual([
      { asset_type: AssetType.COLLATERAL },
      { asset_type: AssetType.CONDITIONAL, token_id: "token-1" }
    ]);
  });

  test("refreshes CLOB cached balances when requested", async () => {
    const executor: BalanceExecutor = {
      getBalanceAllowance: vi.fn(async () => ({ balance: "1000000", allowances: {} })),
      updateBalanceAllowance: vi.fn()
    };
    const service = createBalanceService(config, executor);

    await service.snapshot({ assetId: "token-1", refresh: true });

    expect(executor.updateBalanceAllowance).toHaveBeenCalledWith({ asset_type: AssetType.COLLATERAL });
    expect(executor.updateBalanceAllowance).toHaveBeenCalledWith({
      asset_type: AssetType.CONDITIONAL,
      token_id: "token-1"
    });
  });
});

import {
  AssetType,
  COLLATERAL_TOKEN_DECIMALS,
  CONDITIONAL_TOKEN_DECIMALS,
  type BalanceAllowanceParams,
  type BalanceAllowanceResponse
} from "@polymarket/clob-client-v2";
import { formatUnits } from "viem";
import { createAuthenticatedClobClient, type TradingConfig } from "./trading.js";

export interface BalanceAsset {
  balance: number | null;
  rawBalance: string | null;
  allowances: Record<string, string>;
}

export interface BalancePayload {
  enabled: boolean;
  reason?: "trading_disabled" | "missing_private_key" | "missing_rpc_url";
  collateralBalance: number | null;
  conditionalBalance: number | null;
  collateral?: BalanceAsset;
  conditional?: BalanceAsset;
  lastSyncedAt?: string;
}

export interface BalanceSnapshotOptions {
  assetId?: string;
  refresh?: boolean;
}

export interface BalanceExecutor {
  getBalanceAllowance(params: BalanceAllowanceParams): Promise<BalanceAllowanceResponse>;
  updateBalanceAllowance(params: BalanceAllowanceParams): Promise<unknown>;
}

export function normalizeRawTokenBalance(value: unknown, decimals = COLLATERAL_TOKEN_DECIMALS): number | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^-?\d+$/.test(trimmed)) {
    const parsed = Number(formatUnits(BigInt(trimmed), decimals));
    return Number.isFinite(parsed) ? parsed : null;
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeAsset(response: BalanceAllowanceResponse, decimals: number): BalanceAsset {
  return {
    balance: normalizeRawTokenBalance(response.balance, decimals),
    rawBalance: response.balance ?? null,
    allowances: response.allowances ?? {}
  };
}

function unavailableReason(config: TradingConfig): BalancePayload["reason"] | null {
  if (!config.tradingEnabled) {
    return "trading_disabled";
  }
  if (!config.privateKey.trim()) {
    return "missing_private_key";
  }
  if (!config.rpcUrl.trim()) {
    return "missing_rpc_url";
  }
  return null;
}

export function createClobBalanceExecutor(config: TradingConfig): BalanceExecutor {
  let clientPromise: ReturnType<typeof createAuthenticatedClobClient> | null = null;

  function client() {
    if (!clientPromise) {
      clientPromise = createAuthenticatedClobClient(config).catch((error) => {
        clientPromise = null;
        throw error;
      });
    }
    return clientPromise;
  }

  return {
    async getBalanceAllowance(params: BalanceAllowanceParams): Promise<BalanceAllowanceResponse> {
      return (await client()).getBalanceAllowance(params);
    },
    async updateBalanceAllowance(params: BalanceAllowanceParams): Promise<unknown> {
      return (await client()).updateBalanceAllowance(params);
    }
  };
}

export function createBalanceService(config: TradingConfig, executor = createClobBalanceExecutor(config)) {
  return {
    async snapshot(options: BalanceSnapshotOptions = {}): Promise<BalancePayload> {
      const reason = unavailableReason(config);
      if (reason) {
        return { enabled: false, reason, collateralBalance: null, conditionalBalance: null };
      }

      const collateralParams = { asset_type: AssetType.COLLATERAL };
      const conditionalParams = options.assetId
        ? { asset_type: AssetType.CONDITIONAL, token_id: options.assetId }
        : null;

      if (options.refresh) {
        await executor.updateBalanceAllowance(collateralParams);
        if (conditionalParams) {
          await executor.updateBalanceAllowance(conditionalParams);
        }
      }

      const collateral = normalizeAsset(
        await executor.getBalanceAllowance(collateralParams),
        COLLATERAL_TOKEN_DECIMALS
      );
      const conditional = conditionalParams
        ? normalizeAsset(await executor.getBalanceAllowance(conditionalParams), CONDITIONAL_TOKEN_DECIMALS)
        : undefined;

      return {
        enabled: true,
        collateralBalance: collateral.balance,
        conditionalBalance: conditional?.balance ?? null,
        collateral,
        conditional,
        lastSyncedAt: new Date().toISOString()
      };
    }
  };
}

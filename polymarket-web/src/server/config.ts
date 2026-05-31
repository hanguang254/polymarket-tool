import dotenv from "dotenv";

dotenv.config();

export interface AppConfig {
  host: string;
  port: number;
  clobHost: string;
  gammaHost: string;
  marketWsUrl: string;
  chainId: number;
  rpcUrl: string;
  tradingEnabled: boolean;
  privateKey: string;
  funderAddress: string;
  signatureType: number;
  orderBookPollMs: number;
  polyEdgeApiKey: string;
  polyEdgeHost: string;
  polyEdgeTraderAddress: string;
}

function boolFromEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function numberFromEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const orderBookPollMs = numberFromEnv(env.ORDERBOOK_POLL_MS, 250);

  return {
    host: env.HOST || "127.0.0.1",
    port: numberFromEnv(env.PORT, 8787),
    clobHost: env.POLYMARKET_CLOB_HOST || "https://clob.polymarket.com",
    gammaHost: env.POLYMARKET_GAMMA_HOST || "https://gamma-api.polymarket.com",
    marketWsUrl: env.POLYMARKET_MARKET_WS || "wss://ws-subscriptions-clob.polymarket.com/ws/market",
    chainId: numberFromEnv(env.POLYMARKET_CHAIN_ID, 137),
    rpcUrl: env.POLYGON_RPC_URL || env.RPC_URL || "https://polygon-rpc.com",
    tradingEnabled: boolFromEnv(env.TRADING_ENABLED, false),
    privateKey: env.PRIVATE_KEY || "",
    funderAddress: env.POLYMARKET_FUNDER || env.DEPOSIT_WALLET_ADDRESS || "",
    signatureType: numberFromEnv(env.POLYMARKET_SIGNATURE_TYPE, 3),
    orderBookPollMs: orderBookPollMs <= 0 ? 0 : Math.max(100, orderBookPollMs),
    polyEdgeApiKey: env.POLYEDGE_API_KEY || "",
    polyEdgeHost: env.POLYEDGE_HOST || "https://api.polyedge.dev",
    polyEdgeTraderAddress: env.POLYMARKET_FUNDER || env.DEPOSIT_WALLET_ADDRESS || ""
  };
}

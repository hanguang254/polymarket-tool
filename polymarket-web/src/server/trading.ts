import { ClobClient, OrderType, Side, SignatureTypeV2, type Chain as ClobChain, type TickSize } from "@polymarket/clob-client-v2";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { polygon, polygonAmoy } from "viem/chains";
import { z } from "zod";

export interface TradingConfig {
  tradingEnabled: boolean;
  clobHost: string;
  chainId: number;
  rpcUrl: string;
  privateKey: string;
  funderAddress: string;
  signatureType: number;
}

const TradeRequestSchema = z.object({
  assetId: z.string().min(1),
  outcome: z.string().min(1),
  marketId: z.string().optional().default(""),
  marketSlug: z.string().optional().default(""),
  question: z.string().optional().default(""),
  side: z.enum(["BUY", "SELL"]),
  orderKind: z.enum(["limit", "market"]).default("market"),
  orderType: z.enum(["GTC", "GTD", "FOK", "FAK"]).default("FAK"),
  price: z.number().gt(0).lt(1),
  size: z.number().gt(0),
  tickSize: z.enum(["0.1", "0.01", "0.001", "0.0001"]).default("0.01"),
  negRisk: z.boolean().default(false)
});

export type TradeRequest = z.infer<typeof TradeRequestSchema>;

export interface TradeResult {
  status: "dry_run" | "submitted";
  assetId: string;
  outcome: string;
  marketId: string;
  marketSlug: string;
  question: string;
  side: "BUY" | "SELL";
  orderKind: "limit" | "market";
  orderType: "GTC" | "GTD" | "FOK" | "FAK";
  price: number;
  size: number;
  response?: unknown;
  submittedAt: string;
}

export interface TradeExecutor {
  placeOrder(request: TradeRequest): Promise<unknown>;
}

export function parseTradeRequest(input: unknown): TradeRequest {
  const result = TradeRequestSchema.safeParse(input);
  if (result.success) {
    return result.data;
  }

  const details = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
  throw new Error(`Invalid trade request: ${details}`);
}

function toOrderType(orderType: TradeRequest["orderType"]): OrderType {
  return OrderType[orderType];
}

function toSide(side: TradeRequest["side"]): Side {
  return side === "BUY" ? Side.BUY : Side.SELL;
}

export function normalizePrivateKey(privateKey: string): `0x${string}` {
  const trimmed = privateKey.trim();
  return (trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as `0x${string}`;
}

function viemChain(chainId: number) {
  if (chainId === 137) {
    return polygon;
  }
  if (chainId === 80_002) {
    return polygonAmoy;
  }
  return undefined;
}

export function createPolymarketSigner(config: Pick<TradingConfig, "chainId" | "privateKey" | "rpcUrl">) {
  const rpcUrl = config.rpcUrl.trim();
  if (!rpcUrl) {
    throw new Error("POLYGON_RPC_URL or RPC_URL is required when TRADING_ENABLED=true.");
  }

  const account = privateKeyToAccount(normalizePrivateKey(config.privateKey));
  const chain = viemChain(config.chainId);
  const transport = http(rpcUrl);

  return chain
    ? createWalletClient({ account, chain, transport })
    : createWalletClient({ account, transport });
}

export async function createAuthenticatedClobClient(config: TradingConfig): Promise<ClobClient> {
  const signer = createPolymarketSigner(config);
  const tempClient = new ClobClient({
    host: config.clobHost,
    chain: config.chainId as ClobChain,
    signer
  });
  const creds = await tempClient.createOrDeriveApiKey();

  return new ClobClient({
    host: config.clobHost,
    chain: config.chainId as ClobChain,
    signer,
    creds,
    signatureType: config.signatureType as SignatureTypeV2,
    funderAddress: config.funderAddress || undefined,
    throwOnError: true
  });
}

export function createClobTradeExecutor(config: TradingConfig): TradeExecutor {
  return {
    async placeOrder(request: TradeRequest): Promise<unknown> {
      const client = await createAuthenticatedClobClient(config);
      const options = { tickSize: request.tickSize as TickSize, negRisk: request.negRisk };
      const orderType = toOrderType(request.orderType);

      if (request.orderKind === "limit") {
        if (orderType === OrderType.FOK || orderType === OrderType.FAK) {
          throw new Error("Limit orders must use GTC or GTD orderType.");
        }

        return client.createAndPostOrder(
          {
            tokenID: request.assetId,
            price: request.price,
            size: request.size,
            side: toSide(request.side)
          },
          options,
          orderType as OrderType.GTC | OrderType.GTD
        );
      }

      if (orderType === OrderType.GTC || orderType === OrderType.GTD) {
        throw new Error("Market orders must use FOK or FAK orderType.");
      }

      return client.createAndPostMarketOrder(
        {
          tokenID: request.assetId,
          amount: request.size,
          price: request.price,
          side: toSide(request.side),
          orderType: orderType as OrderType.FOK | OrderType.FAK
        },
        options,
        orderType as OrderType.FOK | OrderType.FAK
      );
    }
  };
}

export function createTradeService(config: TradingConfig, executor = createClobTradeExecutor(config)) {
  return {
    async submit(input: unknown): Promise<TradeResult> {
      const request = parseTradeRequest(input);
      const submittedAt = new Date().toISOString();

      if (!config.tradingEnabled) {
        return {
          status: "dry_run",
          ...request,
          submittedAt
        };
      }

      if (!config.privateKey.trim()) {
        throw new Error("TRADING_ENABLED=true requires PRIVATE_KEY in .env before live orders can be signed.");
      }

      if (!config.rpcUrl.trim()) {
        throw new Error("TRADING_ENABLED=true requires POLYGON_RPC_URL or RPC_URL in .env before live orders can be signed.");
      }

      const response = await executor.placeOrder(request);
      return {
        status: "submitted",
        ...request,
        response,
        submittedAt
      };
    }
  };
}

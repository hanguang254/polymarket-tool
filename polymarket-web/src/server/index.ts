import cors from "cors";
import express from "express";
import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { loadConfig } from "./config.js";
import { createBalanceService } from "./balance.js";
import { fetchCryptoPriceToBeat } from "./cryptoPrice.js";
import { mergeLedgerOpenOrders, syncLedgerRecordsFromTrades } from "./ledgerSync.js";
import { createClobLocalPortfolioExecutor, createLocalPortfolioService } from "./localPortfolio.js";
import { OrderBookStore } from "./orderbook.js";
import {
  computeNextRolloverSlug,
  fetchLatestUpDownMarket,
  fetchMarketBySlug,
  isUpDownInterval,
  MarketWsBridge,
  rolloverTimeMsForMarket,
  type BridgeEvent,
  type PolymarketMarket
} from "./polymarket.js";
import { createOpenOrderService } from "./openOrders.js";
import { fetchPolyEdgePositions } from "./positions.js";
import { defaultPriceFeedConfig, PriceFeedBridge } from "./priceFeeds.js";
import { JsonTradeLedger, type TradeLedgerRecord } from "./tradeLedger.js";
import { createTradeService } from "./trading.js";

const config = loadConfig();
const app = express();
const server = http.createServer(app);
const browserClients = new Set<WebSocket>();
const orderBooks = new OrderBookStore();
const tradeService = createTradeService(config);
const balanceService = createBalanceService(config);
const openOrderService = createOpenOrderService(config);
const localPortfolioExecutor = createClobLocalPortfolioExecutor(config);
const localPortfolioService = createLocalPortfolioService(config, localPortfolioExecutor);
const tradeLedger = new JsonTradeLedger(path.resolve(process.cwd(), "data", "trade-ledger.json"));
let rolloverTimer: NodeJS.Timeout | undefined;

function publicConfig() {
  return {
    tradingEnabled: config.tradingEnabled,
    clobHost: config.clobHost,
    marketWsUrl: config.marketWsUrl,
    chainId: config.chainId,
    signatureType: config.signatureType,
    hasPrivateKey: Boolean(config.privateKey),
    hasFunderAddress: Boolean(config.funderAddress),
    hasPolyEdgeKey: Boolean(config.polyEdgeApiKey),
    polyEdgeTraderAddress: config.polyEdgeTraderAddress
  };
}

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function broadcast(event: BridgeEvent | unknown): void {
  for (const client of browserClients) {
    send(client, event);
  }
}

const marketBridge = new MarketWsBridge(config.marketWsUrl, config.clobHost, orderBooks, broadcast, config.orderBookPollMs);
const priceBridge = new PriceFeedBridge(defaultPriceFeedConfig, broadcast);

function localPortfolioMarket(market: PolymarketMarket | undefined) {
  return market
    ? {
        conditionId: market.conditionId,
        question: market.question,
        outcomes: market.outcomes
      }
    : undefined;
}

async function syncedLedgerRecords(trades: unknown[]): Promise<TradeLedgerRecord[]> {
  const records = await tradeLedger.list();
  const synced = syncLedgerRecordsFromTrades(records, trades);
  if (synced.changed) {
    await tradeLedger.replace(synced.records);
  }
  return synced.records;
}

async function loadMarket(slug: string) {
  const market = await fetchMarketBySlug(config.gammaHost, slug);
  orderBooks.clear();
  marketBridge.subscribe(market);
  scheduleRollover(market);
  return market;
}

function rolloverSlug(market: PolymarketMarket): string | null {
  return computeNextRolloverSlug(market.eventSlug || market.slug);
}

function clearRolloverTimer(): void {
  if (rolloverTimer) {
    clearTimeout(rolloverTimer);
    rolloverTimer = undefined;
  }
}

function scheduleRollover(market: PolymarketMarket): void {
  clearRolloverTimer();
  const nextSlug = rolloverSlug(market);
  const rollAt = rolloverTimeMsForMarket(market);

  if (!nextSlug || !rollAt) {
    broadcast({
      type: "rollover_status",
      message: "Auto rollover unavailable for this market slug",
      receivedAt: Date.now()
    });
    return;
  }

  const delay = Math.max(1_000, rollAt - Date.now());
  broadcast({
    type: "rollover_status",
    message: `Auto rollover armed: ${nextSlug}`,
    nextSlug,
    rollAt,
    receivedAt: Date.now()
  });
  rolloverTimer = setTimeout(() => {
    void rollToNextMarket(nextSlug);
  }, delay);
}

async function rollToNextMarket(nextSlug: string): Promise<void> {
  try {
    const market = await fetchMarketBySlug(config.gammaHost, nextSlug);
    orderBooks.clear();
    marketBridge.subscribe(market);
    broadcast({
      type: "rollover_status",
      message: `Rolled to ${market.eventSlug || market.slug}`,
      nextSlug: rolloverSlug(market),
      rollAt: rolloverTimeMsForMarket(market),
      receivedAt: Date.now()
    });
    scheduleRollover(market);
  } catch (error) {
    broadcast({
      type: "rollover_status",
      message: error instanceof Error ? `Rollover retry: ${error.message}` : "Rollover retry scheduled",
      nextSlug,
      receivedAt: Date.now()
    });
    rolloverTimer = setTimeout(() => {
      void rollToNextMarket(nextSlug);
    }, 2_000);
  }
}

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    currentMarket: marketBridge.getCurrentMarket()?.slug ?? null,
    currentEventSlug: marketBridge.getCurrentMarket()?.eventSlug ?? null,
    nextEventSlug: marketBridge.getCurrentMarket() ? rolloverSlug(marketBridge.getCurrentMarket() as PolymarketMarket) : null,
    priceRows: priceBridge.snapshot(),
    config: publicConfig()
  });
});

app.get("/api/config", (_req, res) => {
  res.json(publicConfig());
});

app.get("/api/positions", async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    if (config.tradingEnabled) {
      const currentMarket = marketBridge.getCurrentMarket();
      const tradeParams = currentMarket?.conditionId ? { market: currentMarket.conditionId } : undefined;
      const trades = currentMarket ? await localPortfolioExecutor.listTrades(tradeParams).catch(() => []) : [];
      const ledgerRecords = await syncedLedgerRecords(trades);
      if (!currentMarket) {
        res.json({
          enabled: true,
          source: "clob_local",
          positions: [],
          totalCount: 0,
          openOrders: [],
          lastSyncedAt: new Date().toISOString(),
          ledgerCount: ledgerRecords.length
        });
        return;
      }

      const positions = await localPortfolioService.snapshot({
        market: localPortfolioMarket(currentMarket),
        books: orderBooks.getAllSnapshots(),
        ledgerRecords,
        trades
      });
      res.json({ ...positions, ledgerCount: ledgerRecords.length, latestLedgerRecord: ledgerRecords[0] ?? null });
      return;
    }

    const positions = await fetchPolyEdgePositions({
      apiKey: config.polyEdgeApiKey,
      traderAddress: config.polyEdgeTraderAddress,
      host: config.polyEdgeHost
    });
    res.json({ ...positions, source: "polyedge" });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to load positions" });
  }
});

app.get("/api/open-orders", async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const market = typeof req.query.market === "string" ? req.query.market : undefined;
    const assetId = typeof req.query.asset_id === "string" ? req.query.asset_id : undefined;
    const params = {
      ...(market ? { market } : {}),
      ...(assetId ? { asset_id: assetId } : {})
    };
    const [orders, trades] = await Promise.all([
      openOrderService.list(params),
      config.tradingEnabled
        ? localPortfolioExecutor.listTrades(params).catch(() => [])
        : Promise.resolve([])
    ]);
    const ledgerRecords = await syncedLedgerRecords(trades);
    res.json({
      ...orders,
      orders: orders.enabled
        ? mergeLedgerOpenOrders(orders.orders, ledgerRecords, { market, assetId, officialTrades: trades })
        : orders.orders
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to load open orders" });
  }
});

app.get("/api/balance", async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const assetId = typeof req.query.asset_id === "string" ? req.query.asset_id : undefined;
    const refresh = req.query.fresh === "1" || req.query.fresh === "true";
    res.json(await balanceService.snapshot({ assetId, refresh }));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to load balance" });
  }
});

app.post("/api/open-orders/:orderId/cancel", async (req, res) => {
  try {
    const result = await openOrderService.cancel(req.params.orderId);
    res.json({ ok: true, result });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to cancel order" });
  }
});

app.get("/api/market/:slug", async (req, res) => {
  try {
    const market = await loadMarket(req.params.slug);
    res.json({ market, books: orderBooks.getAllSnapshots() });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to load market" });
  }
});

app.get("/api/latest-market", async (req, res) => {
  const symbol = String(req.query.symbol || "BTC").trim().toUpperCase();
  const interval = String(req.query.interval || "5m").trim();

  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) {
    res.status(400).json({ error: "Invalid symbol." });
    return;
  }

  if (!isUpDownInterval(interval)) {
    res.status(400).json({ error: "Invalid market interval." });
    return;
  }

  try {
    const market = await fetchLatestUpDownMarket(config.gammaHost, symbol, interval);
    orderBooks.clear();
    marketBridge.subscribe(market);
    scheduleRollover(market);
    res.json({ market, books: orderBooks.getAllSnapshots() });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to load latest market" });
  }
});

app.get("/api/price-to-beat/:slug", async (req, res) => {
  try {
    res.json(await fetchCryptoPriceToBeat(req.params.slug));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to load Price To Beat" });
  }
});

app.post("/api/trade", async (req, res) => {
  try {
    const result = await tradeService.submit(req.body);
    const ledgerRecord = await tradeLedger.append(result);
    res.json({ ...result, ledgerRecord });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to submit trade" });
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (socket) => {
  browserClients.add(socket);
  send(socket, {
    type: "config",
    config: publicConfig(),
    market: marketBridge.getCurrentMarket(),
    books: orderBooks.getAllSnapshots(),
    priceRows: priceBridge.snapshot(),
    receivedAt: Date.now()
  });

  socket.on("message", async (raw) => {
    try {
      const message = JSON.parse(raw.toString()) as { type?: string; slug?: string };
      if (message.type === "subscribe_market" && message.slug) {
        const market = await loadMarket(message.slug);
        send(socket, {
          type: "market_loaded",
          market,
          books: orderBooks.getAllSnapshots(),
          receivedAt: Date.now()
        });
      }
    } catch (error) {
      send(socket, {
        type: "status",
        message: error instanceof Error ? error.message : "Invalid browser message",
        receivedAt: Date.now()
      });
    }
  });

  socket.on("close", () => {
    browserClients.delete(socket);
  });
});

async function mountFrontend(): Promise<void> {
  const isProduction = process.env.NODE_ENV === "production";
  const dirname = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.resolve(dirname, "../../dist/client");

  if (isProduction && existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => res.sendFile(path.join(distDir, "index.html")));
    return;
  }

  const { createServer } = await import("vite");
  const vite = await createServer({
    appType: "spa",
    server: {
      middlewareMode: true,
      hmr: { server }
    }
  });
  app.use(vite.middlewares);
}

await mountFrontend();
priceBridge.start();

server.listen(config.port, config.host, () => {
  console.log(`Polymarket tool running at http://${config.host}:${config.port}`);
  console.log(`Trading mode: ${config.tradingEnabled ? "LIVE" : "DRY RUN"}`);
});

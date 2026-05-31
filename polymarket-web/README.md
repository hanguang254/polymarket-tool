# Polymarket Web Tool

Local Binance/Chainlink price stream dashboard plus optional Polymarket order-book view with backend-signed quick buy/sell actions.

## Run

```powershell
cd polymarket-web
Copy-Item .env.example .env
npm.cmd install
npm.cmd run dev
```

Open `http://127.0.0.1:8788`.

`npm.cmd run dev` frees the configured local port before starting, so a stale dev server will not block restart.

The price stream board loads by default. Select a coin and interval, then load the latest market when you want the Polymarket order book and quick trade controls.

Timed Up/Down slugs such as `btc-updown-15m-1770000000` auto-roll to the next event when the current window ends.

Positions are loaded through PolyEdge. Configure:

```dotenv
POLYEDGE_API_KEY=...
```

The backend uses `POLYMARKET_FUNDER` as the PolyEdge trader address.

## Trading Mode

The app starts in dry-run mode:

```dotenv
TRADING_ENABLED=false
```

To allow live orders, set these in `polymarket-web/.env`:

```dotenv
TRADING_ENABLED=true
PRIVATE_KEY=0x...
POLYMARKET_FUNDER=0x...
POLYMARKET_SIGNATURE_TYPE=3
```

`PRIVATE_KEY` is only read by the backend. The browser never receives it.

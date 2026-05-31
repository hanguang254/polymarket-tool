use anyhow::{Context, Result};
use binance_price_stream::{
    AppConfig, BinanceBookTickerEvent, BinanceTradeEvent, ChainlinkPriceEvent, DashboardRow,
    build_chainlink_subscribe_message, build_combined_stream_url, format_binance_book_ticker_line,
    format_binance_trade_line, format_chainlink_price_line, format_dashboard,
    normalize_chainlink_symbols, parse_binance_book_ticker, parse_binance_combined_trade,
    parse_chainlink_price, read_config_from_str,
};
use futures_util::{SinkExt, StreamExt};
use std::{
    collections::HashSet,
    env, fs,
    io::{self, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio_tungstenite::{connect_async, tungstenite::Message};

const CONFIG_PATH: &str = "config.toml";
const INITIAL_RECONNECT_DELAY: Duration = Duration::from_millis(250);
const MAX_RECONNECT_DELAY: Duration = Duration::from_secs(5);
const RTDS_PING_INTERVAL: Duration = Duration::from_secs(5);
const DASHBOARD_REFRESH_MS: u64 = 50;

#[tokio::main]
async fn main() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let raw_mode = env::args().any(|arg| arg == "--raw");
    let config = load_config(CONFIG_PATH)?;
    let binance = config.exchange.binance;
    let chainlink = config.exchange.chainlink;
    let output = if raw_mode {
        OutputMode::Raw
    } else {
        OutputMode::Dashboard(Arc::new(Mutex::new(MarketState::new(
            &binance.symbols,
            binance.book_symbols.as_deref(),
            &chainlink.symbols,
        )?)))
    };

    let binance_output = output.clone();
    let chainlink_output = output.clone();

    let mut binance_task = tokio::spawn(async move {
        run_binance_price_stream(
            &binance.ws_url,
            &binance.symbols,
            binance.book_symbols.as_deref(),
            binance_output,
        )
        .await
    });
    let mut chainlink_task = tokio::spawn(async move {
        run_chainlink_price_stream(&chainlink.ws_url, &chainlink.symbols, chainlink_output).await
    });
    let mut dashboard_task = match output {
        OutputMode::Raw => None,
        OutputMode::Dashboard(state) => Some(tokio::spawn(run_dashboard_renderer(
            state,
            DASHBOARD_REFRESH_MS,
        ))),
    };

    if let Some(dashboard_task) = dashboard_task.as_mut() {
        tokio::select! {
            result = &mut binance_task => result.context("binance task join failed")?,
            result = &mut chainlink_task => result.context("chainlink task join failed")?,
            result = dashboard_task => result.context("dashboard task join failed")?,
            _ = tokio::signal::ctrl_c() => {
                eprintln!("shutdown requested");
                binance_task.abort();
                chainlink_task.abort();
                Ok(())
            }
        }
    } else {
        tokio::select! {
            result = &mut binance_task => result.context("binance task join failed")?,
            result = &mut chainlink_task => result.context("chainlink task join failed")?,
            _ = tokio::signal::ctrl_c() => {
                eprintln!("shutdown requested");
                binance_task.abort();
                chainlink_task.abort();
                Ok(())
            }
        }
    }
}

fn load_config(path: impl AsRef<Path>) -> Result<AppConfig> {
    let path = path.as_ref();
    if path.exists() {
        let input = fs::read_to_string(path)
            .with_context(|| format!("failed to read {}", path.display()))?;
        read_config_from_str(&input).with_context(|| format!("failed to parse {}", path.display()))
    } else {
        Ok(AppConfig::default_binance())
    }
}

#[derive(Clone)]
enum OutputMode {
    Raw,
    Dashboard(SharedMarketState),
}

type SharedMarketState = Arc<Mutex<MarketState>>;

#[derive(Debug, Clone)]
struct MarketState {
    rows: Vec<MarketRowState>,
}

#[derive(Debug, Clone)]
struct MarketRowState {
    symbol: String,
    binance_trade: Option<LatestQuote>,
    binance_book: Option<LatestQuote>,
    chainlink: Option<LatestQuote>,
}

#[derive(Debug, Clone)]
struct LatestQuote {
    price: f64,
    lag_ms: u64,
    relay_lag_ms: Option<u64>,
}

impl MarketState {
    fn new(
        binance_symbols: &[String],
        binance_book_symbols: Option<&[String]>,
        chainlink_symbols: &[String],
    ) -> Result<Self> {
        let mut symbols = Vec::new();

        for symbol in normalize_chainlink_symbols(chainlink_symbols)? {
            push_unique_symbol(&mut symbols, chainlink_symbol_to_base(&symbol));
        }

        for stream in binance_symbols {
            push_unique_symbol(&mut symbols, binance_stream_to_base(stream));
        }

        for stream in effective_book_symbols(binance_symbols, binance_book_symbols) {
            push_unique_symbol(&mut symbols, binance_stream_to_base(&stream));
        }

        Ok(Self {
            rows: symbols
                .into_iter()
                .map(|symbol| MarketRowState {
                    symbol,
                    binance_trade: None,
                    binance_book: None,
                    chainlink: None,
                })
                .collect(),
        })
    }

    fn update_binance_trade(&mut self, trade: &BinanceTradeEvent, received_time_ms: u64) {
        let symbol = binance_symbol_to_base(&trade.symbol);
        let Some(row) = self.rows.iter_mut().find(|row| row.symbol == symbol) else {
            return;
        };
        let Ok(price) = trade.price.parse::<f64>() else {
            return;
        };

        row.binance_trade = Some(LatestQuote {
            price,
            lag_ms: received_time_ms.saturating_sub(trade.event_time_ms),
            relay_lag_ms: None,
        });
    }

    fn update_binance_book(&mut self, book: &BinanceBookTickerEvent, received_time_ms: u64) {
        let symbol = binance_symbol_to_base(&book.symbol);
        let Some(row) = self.rows.iter_mut().find(|row| row.symbol == symbol) else {
            return;
        };
        let Ok(price) = book.mid_price() else {
            return;
        };

        row.binance_book = Some(LatestQuote {
            price,
            lag_ms: received_time_ms,
            relay_lag_ms: None,
        });
    }

    fn update_chainlink(&mut self, price: &ChainlinkPriceEvent, received_time_ms: u64) {
        let symbol = chainlink_symbol_to_base(&price.symbol);
        let Some(row) = self.rows.iter_mut().find(|row| row.symbol == symbol) else {
            return;
        };
        let Ok(value) = price.price.parse::<f64>() else {
            return;
        };

        row.chainlink = Some(LatestQuote {
            price: value,
            lag_ms: received_time_ms.saturating_sub(price.feed_time_ms),
            relay_lag_ms: Some(price.server_time_ms.saturating_sub(price.feed_time_ms)),
        });
    }

    fn dashboard_rows(&self, now_ms: u64) -> Vec<DashboardRow> {
        self.rows
            .iter()
            .map(|row| DashboardRow {
                symbol: row.symbol.clone(),
                binance_trade_price: row.binance_trade.as_ref().map(|quote| quote.price),
                binance_trade_lag_ms: row.binance_trade.as_ref().map(|quote| quote.lag_ms),
                binance_mid_price: row.binance_book.as_ref().map(|quote| quote.price),
                binance_mid_lag_ms: row
                    .binance_book
                    .as_ref()
                    .map(|quote| now_ms.saturating_sub(quote.lag_ms)),
                chainlink_price: row.chainlink.as_ref().map(|quote| quote.price),
                chainlink_lag_ms: row.chainlink.as_ref().map(|quote| quote.lag_ms),
                chainlink_relay_lag_ms: row.chainlink.as_ref().and_then(|quote| quote.relay_lag_ms),
            })
            .collect()
    }
}

fn push_unique_symbol(symbols: &mut Vec<String>, symbol: String) {
    if !symbols.iter().any(|known| known == &symbol) {
        symbols.push(symbol);
    }
}

fn binance_stream_to_base(stream: &str) -> String {
    let symbol = stream.split('@').next().unwrap_or(stream);
    binance_symbol_to_base(symbol)
}

fn effective_book_symbols(
    trade_symbols: &[String],
    configured_book_symbols: Option<&[String]>,
) -> Vec<String> {
    if let Some(book_symbols) = configured_book_symbols {
        return book_symbols.to_vec();
    }

    trade_symbols
        .iter()
        .map(|stream| {
            let symbol = stream.split('@').next().unwrap_or(stream);
            format!("{}@bookTicker", symbol.trim().to_ascii_lowercase())
        })
        .collect()
}

fn combined_binance_streams(
    trade_symbols: &[String],
    configured_book_symbols: Option<&[String]>,
) -> Vec<String> {
    let mut streams = trade_symbols.to_vec();
    streams.extend(effective_book_symbols(
        trade_symbols,
        configured_book_symbols,
    ));
    streams
}

fn binance_symbol_to_base(symbol: &str) -> String {
    let normalized = symbol.trim().to_ascii_uppercase();
    normalized
        .strip_suffix("USDT")
        .unwrap_or(&normalized)
        .to_string()
}

fn chainlink_symbol_to_base(symbol: &str) -> String {
    symbol
        .split('/')
        .next()
        .unwrap_or(symbol)
        .trim()
        .to_ascii_uppercase()
}

async fn run_binance_price_stream(
    ws_url: &str,
    trade_symbols: &[String],
    book_symbols: Option<&[String]>,
    output: OutputMode,
) -> Result<()> {
    let streams = combined_binance_streams(trade_symbols, book_symbols);
    let url = build_combined_stream_url(ws_url, &streams)?;
    let mut reconnect_delay = INITIAL_RECONNECT_DELAY;

    loop {
        eprintln!("connecting binance {url}");

        match stream_binance_once(&url, &output).await {
            Ok(()) => {
                reconnect_delay = INITIAL_RECONNECT_DELAY;
            }
            Err(err) => {
                eprintln!("binance stream disconnected: {err:#}");
                eprintln!("reconnecting binance in {} ms", reconnect_delay.as_millis());
                tokio::time::sleep(reconnect_delay).await;
                reconnect_delay = (reconnect_delay * 2).min(MAX_RECONNECT_DELAY);
            }
        }
    }
}

async fn run_chainlink_price_stream(
    ws_url: &str,
    symbols: &[String],
    output: OutputMode,
) -> Result<()> {
    let subscribe_message = build_chainlink_subscribe_message(symbols)?;
    let allowed_symbols: HashSet<String> =
        normalize_chainlink_symbols(symbols)?.into_iter().collect();
    let mut reconnect_delay = INITIAL_RECONNECT_DELAY;

    loop {
        eprintln!("connecting chainlink {ws_url}");

        match stream_chainlink_once(ws_url, &subscribe_message, &allowed_symbols, &output).await {
            Ok(()) => {
                reconnect_delay = INITIAL_RECONNECT_DELAY;
            }
            Err(err) => {
                eprintln!("chainlink stream disconnected: {err:#}");
                eprintln!(
                    "reconnecting chainlink in {} ms",
                    reconnect_delay.as_millis()
                );
                tokio::time::sleep(reconnect_delay).await;
                reconnect_delay = (reconnect_delay * 2).min(MAX_RECONNECT_DELAY);
            }
        }
    }
}

async fn stream_binance_once(url: &str, output: &OutputMode) -> Result<()> {
    let (ws_stream, _) = connect_async(url)
        .await
        .with_context(|| format!("websocket connect failed: {url}"))?;
    let (mut write, mut read) = ws_stream.split();

    loop {
        let Some(message) = read.next().await else {
            anyhow::bail!("websocket closed by remote");
        };

        match message.context("websocket read failed")? {
            Message::Text(text) => handle_binance_trade(text.as_bytes(), output)?,
            Message::Binary(bytes) => handle_binance_trade(bytes.as_ref(), output)?,
            Message::Ping(payload) => {
                write
                    .send(Message::Pong(payload))
                    .await
                    .context("websocket pong failed")?;
            }
            Message::Pong(_) => {}
            Message::Close(frame) => {
                anyhow::bail!("websocket close frame: {frame:?}");
            }
            Message::Frame(_) => {}
        }
    }
}

async fn stream_chainlink_once(
    ws_url: &str,
    subscribe_message: &str,
    allowed_symbols: &HashSet<String>,
    output: &OutputMode,
) -> Result<()> {
    let (ws_stream, _) = connect_async(ws_url)
        .await
        .with_context(|| format!("websocket connect failed: {ws_url}"))?;
    let (mut write, mut read) = ws_stream.split();

    write
        .send(Message::Text(subscribe_message.to_string().into()))
        .await
        .context("chainlink subscribe failed")?;

    let mut ping_interval = tokio::time::interval_at(
        tokio::time::Instant::now() + RTDS_PING_INTERVAL,
        RTDS_PING_INTERVAL,
    );

    loop {
        tokio::select! {
            _ = ping_interval.tick() => {
                write
                    .send(Message::Text("PING".into()))
                    .await
                    .context("chainlink ping failed")?;
            }
            message = read.next() => {
                let Some(message) = message else {
                    anyhow::bail!("websocket closed by remote");
                };

                match message.context("websocket read failed")? {
                    Message::Text(text) => handle_chainlink_price(text.as_bytes(), allowed_symbols, output)?,
                    Message::Binary(bytes) => handle_chainlink_price(bytes.as_ref(), allowed_symbols, output)?,
                    Message::Ping(payload) => {
                        write.send(Message::Pong(payload)).await.context("websocket pong failed")?;
                    }
                    Message::Pong(_) => {}
                    Message::Close(frame) => {
                        anyhow::bail!("websocket close frame: {frame:?}");
                    }
                    Message::Frame(_) => {}
                }
            }
        }
    }
}

fn handle_binance_trade(payload: &[u8], output: &OutputMode) -> Result<()> {
    if let Ok(trade) = parse_binance_combined_trade(payload) {
        let received_time_ms = unix_time_ms();
        match output {
            OutputMode::Raw => {
                print_line(&format_binance_trade_line(&trade, received_time_ms))?;
            }
            OutputMode::Dashboard(state) => {
                state
                    .lock()
                    .expect("market state mutex poisoned")
                    .update_binance_trade(&trade, received_time_ms);
            }
        }
        return Ok(());
    }

    match parse_binance_book_ticker(payload) {
        Ok(book) => {
            let received_time_ms = unix_time_ms();
            match output {
                OutputMode::Raw => {
                    print_line(&format_binance_book_ticker_line(&book, received_time_ms))?;
                }
                OutputMode::Dashboard(state) => {
                    state
                        .lock()
                        .expect("market state mutex poisoned")
                        .update_binance_book(&book, received_time_ms);
                }
            }
        }
        Err(err) => {
            eprintln!("ignored binance payload: {err}");
        }
    }

    Ok(())
}

fn handle_chainlink_price(
    payload: &[u8],
    allowed_symbols: &HashSet<String>,
    output: &OutputMode,
) -> Result<()> {
    if payload.iter().all(u8::is_ascii_whitespace) {
        return Ok(());
    }

    match parse_chainlink_price(payload) {
        Ok(price) => {
            if allowed_symbols.contains(&price.symbol) {
                let received_time_ms = unix_time_ms();
                match output {
                    OutputMode::Raw => {
                        print_line(&format_chainlink_price_line(&price, received_time_ms))?;
                    }
                    OutputMode::Dashboard(state) => {
                        state
                            .lock()
                            .expect("market state mutex poisoned")
                            .update_chainlink(&price, received_time_ms);
                    }
                }
            }
        }
        Err(err) => {
            eprintln!("ignored chainlink payload: {err}");
        }
    }

    Ok(())
}

async fn run_dashboard_renderer(state: SharedMarketState, refresh_ms: u64) -> Result<()> {
    let mut interval = tokio::time::interval(Duration::from_millis(refresh_ms));

    loop {
        interval.tick().await;
        let now_ms = unix_time_ms();
        let rows = {
            state
                .lock()
                .expect("market state mutex poisoned")
                .dashboard_rows(now_ms)
        };
        let frame = format_dashboard(&rows, refresh_ms, now_ms);
        let mut stdout = io::stdout().lock();
        write!(stdout, "\x1B[2J\x1B[H{frame}")?;
        stdout.flush()?;
    }
}

fn print_line(line: &str) -> Result<()> {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{line}")?;
    stdout.flush()?;
    Ok(())
}

fn unix_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

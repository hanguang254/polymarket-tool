use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct AppConfig {
    pub exchange: ExchangeConfig,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct ExchangeConfig {
    pub binance: BinanceConfig,
    pub chainlink: ChainlinkConfig,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct BinanceConfig {
    pub ws_url: String,
    pub symbols: Vec<String>,
    pub book_symbols: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct ChainlinkConfig {
    pub ws_url: String,
    pub symbols: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BinanceTradeEvent {
    pub stream: String,
    pub symbol: String,
    pub trade_id: u64,
    pub price: String,
    pub quantity: String,
    pub event_time_ms: u64,
    pub trade_time_ms: u64,
    pub buyer_is_maker: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BinanceBookTickerEvent {
    pub stream: String,
    pub symbol: String,
    pub update_id: u64,
    pub bid_price: String,
    pub bid_quantity: String,
    pub ask_price: String,
    pub ask_quantity: String,
}

impl BinanceBookTickerEvent {
    pub fn mid_price(&self) -> Result<f64, StreamError> {
        let bid = self
            .bid_price
            .parse::<f64>()
            .map_err(|_| StreamError::InvalidPriceValue(self.bid_price.clone()))?;
        let ask = self
            .ask_price
            .parse::<f64>()
            .map_err(|_| StreamError::InvalidPriceValue(self.ask_price.clone()))?;

        Ok((bid + ask) / 2.0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainlinkPriceEvent {
    pub symbol: String,
    pub price: String,
    pub feed_time_ms: u64,
    pub server_time_ms: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DashboardRow {
    pub symbol: String,
    pub binance_trade_price: Option<f64>,
    pub binance_trade_lag_ms: Option<u64>,
    pub binance_mid_price: Option<f64>,
    pub binance_mid_lag_ms: Option<u64>,
    pub chainlink_price: Option<f64>,
    pub chainlink_lag_ms: Option<u64>,
    pub chainlink_relay_lag_ms: Option<u64>,
}

#[derive(Debug)]
pub enum StreamError {
    EmptyStreamList,
    InvalidStreamName(String),
    InvalidPriceValue(String),
    Json(serde_json::Error),
    Toml(toml::de::Error),
    UnexpectedEvent(String),
}

impl fmt::Display for StreamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyStreamList => write!(f, "binance stream list is empty"),
            Self::InvalidStreamName(name) => write!(f, "invalid binance stream name: {name:?}"),
            Self::InvalidPriceValue(value) => write!(f, "invalid price value: {value}"),
            Self::Json(err) => write!(f, "invalid binance JSON payload: {err}"),
            Self::Toml(err) => write!(f, "invalid config TOML: {err}"),
            Self::UnexpectedEvent(event) => {
                write!(f, "expected binance trade event, got {event:?}")
            }
        }
    }
}

impl std::error::Error for StreamError {}

impl From<serde_json::Error> for StreamError {
    fn from(value: serde_json::Error) -> Self {
        Self::Json(value)
    }
}

impl From<toml::de::Error> for StreamError {
    fn from(value: toml::de::Error) -> Self {
        Self::Toml(value)
    }
}

impl AppConfig {
    pub fn default_binance() -> Self {
        Self {
            exchange: ExchangeConfig {
                binance: BinanceConfig {
                    ws_url: "wss://stream.binance.com:9443".to_string(),
                    symbols: vec![
                        "btcusdt@trade".to_string(),
                        "ethusdt@trade".to_string(),
                        "solusdt@trade".to_string(),
                        "bnbusdt@trade".to_string(),
                        "xrpusdt@trade".to_string(),
                        "dogeusdt@trade".to_string(),
                    ],
                    book_symbols: Some(vec![
                        "btcusdt@bookTicker".to_string(),
                        "ethusdt@bookTicker".to_string(),
                        "solusdt@bookTicker".to_string(),
                        "bnbusdt@bookTicker".to_string(),
                        "xrpusdt@bookTicker".to_string(),
                        "dogeusdt@bookTicker".to_string(),
                    ]),
                },
                chainlink: ChainlinkConfig {
                    ws_url: "wss://ws-live-data.polymarket.com".to_string(),
                    symbols: vec![
                        "btc/usd".to_string(),
                        "eth/usd".to_string(),
                        "sol/usd".to_string(),
                        "bnb/usd".to_string(),
                        "xrp/usd".to_string(),
                        "doge/usd".to_string(),
                    ],
                },
            },
        }
    }
}

pub fn read_config_from_str(input: &str) -> Result<AppConfig, StreamError> {
    Ok(toml::from_str(input)?)
}

pub fn build_combined_stream_url(ws_url: &str, streams: &[String]) -> Result<String, StreamError> {
    let stream_path = normalize_streams(streams)?.join("/");
    let base = ws_url.trim().trim_end_matches('/');

    Ok(format!("{base}/stream?streams={stream_path}"))
}

pub fn build_chainlink_subscribe_message(symbols: &[String]) -> Result<String, StreamError> {
    let _ = normalize_chainlink_symbols(symbols)?;
    let message = RtdsSubscribeMessage {
        action: "subscribe",
        subscriptions: vec![RtdsSubscription {
            topic: "crypto_prices_chainlink",
            message_type: "*",
            filters: String::new(),
        }],
    };

    Ok(serde_json::to_string(&message)?)
}

fn normalize_streams(streams: &[String]) -> Result<Vec<String>, StreamError> {
    if streams.is_empty() {
        return Err(StreamError::EmptyStreamList);
    }

    streams
        .iter()
        .map(|stream| {
            let normalized = normalize_binance_stream(stream)?;
            if normalized.is_empty() {
                return Err(StreamError::InvalidStreamName(stream.clone()));
            }
            Ok(normalized)
        })
        .collect()
}

fn normalize_binance_stream(stream: &str) -> Result<String, StreamError> {
    let trimmed = stream.trim();
    if trimmed.is_empty() || trimmed.contains('/') {
        return Err(StreamError::InvalidStreamName(stream.to_string()));
    }

    let Some((symbol, suffix)) = trimmed.split_once('@') else {
        return Ok(trimmed.to_ascii_lowercase());
    };

    if symbol.trim().is_empty() || suffix.trim().is_empty() {
        return Err(StreamError::InvalidStreamName(stream.to_string()));
    }

    Ok(format!(
        "{}@{}",
        symbol.trim().to_ascii_lowercase(),
        normalize_binance_stream_suffix(suffix.trim())
    ))
}

fn normalize_binance_stream_suffix(suffix: &str) -> String {
    if suffix.eq_ignore_ascii_case("bookticker") {
        "bookTicker".to_string()
    } else if suffix.eq_ignore_ascii_case("aggtrade") {
        "aggTrade".to_string()
    } else if suffix.eq_ignore_ascii_case("miniticker") {
        "miniTicker".to_string()
    } else if suffix.eq_ignore_ascii_case("avgprice") {
        "avgPrice".to_string()
    } else {
        suffix.to_ascii_lowercase()
    }
}

pub fn normalize_chainlink_symbols(symbols: &[String]) -> Result<Vec<String>, StreamError> {
    if symbols.is_empty() {
        return Err(StreamError::EmptyStreamList);
    }

    symbols
        .iter()
        .map(|symbol| {
            let normalized = symbol.trim().to_ascii_lowercase();
            if normalized.is_empty() || !normalized.contains('/') {
                return Err(StreamError::InvalidStreamName(symbol.clone()));
            }
            Ok(normalized)
        })
        .collect()
}

pub fn parse_binance_combined_trade(payload: &[u8]) -> Result<BinanceTradeEvent, StreamError> {
    let payload: CombinedTradePayload<'_> = serde_json::from_slice(payload)?;

    if payload.data.event_type != "trade" {
        return Err(StreamError::UnexpectedEvent(
            payload.data.event_type.to_string(),
        ));
    }

    Ok(BinanceTradeEvent {
        stream: payload.stream.to_string(),
        symbol: payload.data.symbol.to_string(),
        trade_id: payload.data.trade_id,
        price: payload.data.price.to_string(),
        quantity: payload.data.quantity.to_string(),
        event_time_ms: payload.data.event_time_ms,
        trade_time_ms: payload.data.trade_time_ms,
        buyer_is_maker: payload.data.buyer_is_maker,
    })
}

pub fn parse_binance_book_ticker(payload: &[u8]) -> Result<BinanceBookTickerEvent, StreamError> {
    let payload: CombinedBookTickerPayload<'_> = serde_json::from_slice(payload)?;

    Ok(BinanceBookTickerEvent {
        stream: payload.stream.to_string(),
        symbol: payload.data.symbol.to_string(),
        update_id: payload.data.update_id,
        bid_price: payload.data.bid_price.to_string(),
        bid_quantity: payload.data.bid_quantity.to_string(),
        ask_price: payload.data.ask_price.to_string(),
        ask_quantity: payload.data.ask_quantity.to_string(),
    })
}

pub fn parse_chainlink_price(payload: &[u8]) -> Result<ChainlinkPriceEvent, StreamError> {
    let payload: RtdsPricePayload<'_> = serde_json::from_slice(payload)?;

    if payload.topic != "crypto_prices_chainlink" || payload.message_type != "update" {
        return Err(StreamError::UnexpectedEvent(format!(
            "{}/{}",
            payload.topic, payload.message_type
        )));
    }

    Ok(ChainlinkPriceEvent {
        symbol: payload.payload.symbol.to_string(),
        price: price_value_to_string(&payload.payload.value)?,
        feed_time_ms: payload.payload.timestamp,
        server_time_ms: payload.timestamp,
    })
}

fn price_value_to_string(value: &serde_json::Value) -> Result<String, StreamError> {
    match value {
        serde_json::Value::Number(number) => Ok(number.to_string()),
        serde_json::Value::String(text) => Ok(text.clone()),
        other => Err(StreamError::InvalidPriceValue(other.to_string())),
    }
}

pub fn format_binance_trade_line(trade: &BinanceTradeEvent, received_time_ms: u64) -> String {
    let lag_ms = received_time_ms.saturating_sub(trade.event_time_ms);
    format!(
        "source=binance recv={} feed_ts={} trade_ts={} lag_ms={} symbol={} price={} qty={} trade_id={} maker={}",
        received_time_ms,
        trade.event_time_ms,
        trade.trade_time_ms,
        lag_ms,
        trade.symbol,
        trade.price,
        trade.quantity,
        trade.trade_id,
        trade.buyer_is_maker
    )
}

pub fn format_binance_book_ticker_line(
    book: &BinanceBookTickerEvent,
    received_time_ms: u64,
) -> String {
    let mid = book
        .mid_price()
        .map(|price| format!("{price:.8}"))
        .unwrap_or_else(|_| "--".to_string());
    format!(
        "source=binance_book recv={} symbol={} bid={} ask={} mid={} update_id={}",
        received_time_ms, book.symbol, book.bid_price, book.ask_price, mid, book.update_id
    )
}

pub fn format_chainlink_price_line(price: &ChainlinkPriceEvent, received_time_ms: u64) -> String {
    let lag_ms = received_time_ms.saturating_sub(price.feed_time_ms);
    let relay_lag_ms = price.server_time_ms.saturating_sub(price.feed_time_ms);
    format!(
        "source=chainlink recv={} feed_ts={} server_ts={} lag_ms={} relay_lag_ms={} symbol={} price={}",
        received_time_ms,
        price.feed_time_ms,
        price.server_time_ms,
        lag_ms,
        relay_lag_ms,
        price.symbol,
        price.price
    )
}

pub fn format_dashboard(rows: &[DashboardRow], refresh_ms: u64, now_ms: u64) -> String {
    let mut output = String::new();
    output.push_str(&format!(
        "Binance vs Chainlink realtime monitor | refresh={refresh_ms}ms | updated={now_ms}\n"
    ));
    output.push_str(
        "SYMBOL        B_TRADE   BT_LAG            B_MID   BM_AGE        CHAINLINK    C_LAG    RELAY     DIFF_MID%\n",
    );
    output.push_str(
        "------------------------------------------------------------------------------------------------\n",
    );

    for row in rows {
        output.push_str(&format!(
            "{:<6} {:>17} {:>8} {:>17} {:>8} {:>17} {:>8} {:>8} {:>11}\n",
            row.symbol,
            format_price(row.binance_trade_price),
            format_latency(row.binance_trade_lag_ms),
            format_price(row.binance_mid_price),
            format_latency(row.binance_mid_lag_ms),
            format_price(row.chainlink_price),
            format_latency(row.chainlink_lag_ms),
            format_latency(row.chainlink_relay_lag_ms),
            format_diff(row.binance_mid_price, row.chainlink_price),
        ));
    }

    output.push_str("\nCtrl+C stop | --raw prints every tick\n");
    output
}

fn format_price(price: Option<f64>) -> String {
    match price {
        Some(price) => format!("{price:.8}"),
        None => "--".to_string(),
    }
}

fn format_latency(lag_ms: Option<u64>) -> String {
    match lag_ms {
        Some(lag_ms) => format!("{lag_ms}ms"),
        None => "--".to_string(),
    }
}

fn format_diff(binance_price: Option<f64>, chainlink_price: Option<f64>) -> String {
    match (binance_price, chainlink_price) {
        (Some(binance_price), Some(chainlink_price)) if binance_price != 0.0 => {
            let diff_pct = (chainlink_price - binance_price) / binance_price * 100.0;
            format!("{diff_pct:+.4}%")
        }
        _ => "--".to_string(),
    }
}

pub fn parse_combined_trade(payload: &[u8]) -> Result<BinanceTradeEvent, StreamError> {
    parse_binance_combined_trade(payload)
}

pub fn format_trade_line(trade: &BinanceTradeEvent, received_time_ms: u64) -> String {
    format_binance_trade_line(trade, received_time_ms)
}

#[derive(Debug, Serialize)]
struct RtdsSubscribeMessage {
    action: &'static str,
    subscriptions: Vec<RtdsSubscription>,
}

#[derive(Debug, Serialize)]
struct RtdsSubscription {
    topic: &'static str,
    #[serde(rename = "type")]
    message_type: &'static str,
    filters: String,
}

#[derive(Debug, Deserialize)]
struct CombinedTradePayload<'a> {
    #[serde(borrow)]
    stream: &'a str,
    #[serde(borrow)]
    data: RawTrade<'a>,
}

#[derive(Debug, Deserialize)]
struct CombinedBookTickerPayload<'a> {
    #[serde(borrow)]
    stream: &'a str,
    #[serde(borrow)]
    data: RawBookTicker<'a>,
}

#[derive(Debug, Deserialize)]
struct RawBookTicker<'a> {
    #[serde(rename = "u")]
    update_id: u64,
    #[serde(rename = "s", borrow)]
    symbol: &'a str,
    #[serde(rename = "b", borrow)]
    bid_price: &'a str,
    #[serde(rename = "B", borrow)]
    bid_quantity: &'a str,
    #[serde(rename = "a", borrow)]
    ask_price: &'a str,
    #[serde(rename = "A", borrow)]
    ask_quantity: &'a str,
}

#[derive(Debug, Deserialize)]
struct RawTrade<'a> {
    #[serde(rename = "e", borrow)]
    event_type: &'a str,
    #[serde(rename = "E")]
    event_time_ms: u64,
    #[serde(rename = "s", borrow)]
    symbol: &'a str,
    #[serde(rename = "t")]
    trade_id: u64,
    #[serde(rename = "p", borrow)]
    price: &'a str,
    #[serde(rename = "q", borrow)]
    quantity: &'a str,
    #[serde(rename = "T")]
    trade_time_ms: u64,
    #[serde(rename = "m")]
    buyer_is_maker: bool,
}

#[derive(Debug, Deserialize)]
struct RtdsPricePayload<'a> {
    #[serde(borrow)]
    topic: &'a str,
    #[serde(rename = "type", borrow)]
    message_type: &'a str,
    timestamp: u64,
    #[serde(borrow)]
    payload: RtdsPriceData<'a>,
}

#[derive(Debug, Deserialize)]
struct RtdsPriceData<'a> {
    #[serde(borrow)]
    symbol: &'a str,
    timestamp: u64,
    value: serde_json::Value,
}

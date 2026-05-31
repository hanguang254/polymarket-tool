use binance_price_stream::{
    AppConfig, BinanceBookTickerEvent, BinanceTradeEvent, ChainlinkPriceEvent, DashboardRow,
    build_chainlink_subscribe_message, build_combined_stream_url, format_binance_book_ticker_line,
    format_binance_trade_line, format_chainlink_price_line, format_dashboard,
    parse_binance_book_ticker, parse_binance_combined_trade, parse_chainlink_price,
    read_config_from_str,
};

const CONFIG: &str = r#"
[exchange.binance]
ws_url = "wss://stream.binance.com:9443"
symbols = ["btcusdt@trade", "ethusdt@trade", "solusdt@trade"]
book_symbols = ["btcusdt@bookTicker", "ethusdt@bookTicker", "solusdt@bookTicker"]

[exchange.chainlink]
ws_url = "wss://ws-live-data.polymarket.com"
symbols = ["btc/usd", "eth/usd", "sol/usd"]
"#;

#[test]
fn reads_exchange_config_from_toml() {
    let config = read_config_from_str(CONFIG).expect("valid config");

    assert_eq!(
        config.exchange.binance.ws_url,
        "wss://stream.binance.com:9443"
    );
    assert_eq!(
        config.exchange.binance.symbols,
        vec!["btcusdt@trade", "ethusdt@trade", "solusdt@trade"]
    );
    assert_eq!(
        config.exchange.binance.book_symbols,
        Some(vec![
            "btcusdt@bookTicker".to_string(),
            "ethusdt@bookTicker".to_string(),
            "solusdt@bookTicker".to_string()
        ])
    );
    assert_eq!(
        config.exchange.chainlink.ws_url,
        "wss://ws-live-data.polymarket.com"
    );
    assert_eq!(
        config.exchange.chainlink.symbols,
        vec!["btc/usd", "eth/usd", "sol/usd"]
    );
}

#[test]
fn parses_binance_combined_book_ticker_payload() {
    let payload = r#"{
        "stream": "btcusdt@bookTicker",
        "data": {
            "u": 400900217,
            "s": "BTCUSDT",
            "b": "73890.10000000",
            "B": "0.21000000",
            "a": "73890.30000000",
            "A": "0.41000000"
        }
    }"#;

    let book = parse_binance_book_ticker(payload.as_bytes()).expect("book ticker payload");

    assert_eq!(book.stream, "btcusdt@bookTicker");
    assert_eq!(book.symbol, "BTCUSDT");
    assert_eq!(book.update_id, 400900217);
    assert_eq!(book.bid_price, "73890.10000000");
    assert_eq!(book.ask_price, "73890.30000000");
    let mid = book.mid_price().expect("mid price");
    assert!((mid - 73_890.2).abs() < 0.00000001);
}

#[test]
fn formats_binance_book_ticker_line_with_mid_price_and_receive_time() {
    let book = BinanceBookTickerEvent {
        stream: "btcusdt@bookTicker".to_string(),
        symbol: "BTCUSDT".to_string(),
        update_id: 400900217,
        bid_price: "73890.10000000".to_string(),
        bid_quantity: "0.21000000".to_string(),
        ask_price: "73890.30000000".to_string(),
        ask_quantity: "0.41000000".to_string(),
    };

    let line = format_binance_book_ticker_line(&book, 1_780_185_989_039);

    assert_eq!(
        line,
        "source=binance_book recv=1780185989039 symbol=BTCUSDT bid=73890.10000000 ask=73890.30000000 mid=73890.20000000 update_id=400900217"
    );
}

#[test]
fn builds_single_combined_stream_url_for_low_latency_multiplexing() {
    let config = AppConfig::default_binance();

    let url = build_combined_stream_url(
        &config.exchange.binance.ws_url,
        &["BTCUSDT@trade".to_string(), " ethusdt@trade ".to_string()],
    )
    .expect("combined url");

    assert_eq!(
        url,
        "wss://stream.binance.com:9443/stream?streams=btcusdt@trade/ethusdt@trade"
    );
}

#[test]
fn preserves_book_ticker_stream_case_when_building_combined_url() {
    let url = build_combined_stream_url(
        "wss://stream.binance.com:9443",
        &["BTCUSDT@bookTicker".to_string()],
    )
    .expect("combined url");

    assert_eq!(
        url,
        "wss://stream.binance.com:9443/stream?streams=btcusdt@bookTicker"
    );
}

#[test]
fn parses_binance_combined_trade_payload() {
    let payload = r#"{
        "stream": "btcusdt@trade",
        "data": {
            "e": "trade",
            "E": 1672515782136,
            "s": "BTCUSDT",
            "t": 12345,
            "p": "43000.12000000",
            "q": "0.25000000",
            "T": 1672515782000,
            "m": true,
            "M": true
        }
    }"#;

    let trade = parse_binance_combined_trade(payload.as_bytes()).expect("trade payload");

    assert_eq!(trade.stream, "btcusdt@trade");
    assert_eq!(trade.symbol, "BTCUSDT");
    assert_eq!(trade.trade_id, 12345);
    assert_eq!(trade.price, "43000.12000000");
    assert_eq!(trade.quantity, "0.25000000");
    assert_eq!(trade.event_time_ms, 1672515782136);
    assert_eq!(trade.trade_time_ms, 1672515782000);
    assert!(trade.buyer_is_maker);
}

#[test]
fn formats_binance_trade_line_with_receive_lag_for_fast_monitoring() {
    let trade = BinanceTradeEvent {
        stream: "btcusdt@trade".to_string(),
        symbol: "BTCUSDT".to_string(),
        trade_id: 12345,
        price: "43000.12000000".to_string(),
        quantity: "0.25000000".to_string(),
        event_time_ms: 1_672_515_782_136,
        trade_time_ms: 1_672_515_782_000,
        buyer_is_maker: true,
    };

    let line = format_binance_trade_line(&trade, 1_672_515_782_150);

    assert_eq!(
        line,
        "source=binance recv=1672515782150 feed_ts=1672515782136 trade_ts=1672515782000 lag_ms=14 symbol=BTCUSDT price=43000.12000000 qty=0.25000000 trade_id=12345 maker=true"
    );
}

#[test]
fn builds_chainlink_subscribe_message_for_all_symbols_then_filters_locally() {
    let message =
        build_chainlink_subscribe_message(&["BTC/USD".to_string(), " eth/usd ".to_string()])
            .expect("subscribe message");

    assert_eq!(
        message,
        r#"{"action":"subscribe","subscriptions":[{"topic":"crypto_prices_chainlink","type":"*","filters":""}]}"#
    );
}

#[test]
fn parses_chainlink_rtds_price_payload() {
    let payload = r#"{
        "topic": "crypto_prices_chainlink",
        "type": "update",
        "timestamp": 1753314064237,
        "payload": {
            "symbol": "eth/usd",
            "timestamp": 1753314064213,
            "value": 3456.78
        }
    }"#;

    let price = parse_chainlink_price(payload.as_bytes()).expect("chainlink payload");

    assert_eq!(price.symbol, "eth/usd");
    assert_eq!(price.price, "3456.78");
    assert_eq!(price.feed_time_ms, 1_753_314_064_213);
    assert_eq!(price.server_time_ms, 1_753_314_064_237);
}

#[test]
fn formats_chainlink_line_with_source_and_relay_latency() {
    let price = ChainlinkPriceEvent {
        symbol: "eth/usd".to_string(),
        price: "3456.78".to_string(),
        feed_time_ms: 1_753_314_064_213,
        server_time_ms: 1_753_314_064_237,
    };

    let line = format_chainlink_price_line(&price, 1_753_314_064_260);

    assert_eq!(
        line,
        "source=chainlink recv=1753314064260 feed_ts=1753314064213 server_ts=1753314064237 lag_ms=47 relay_lag_ms=24 symbol=eth/usd price=3456.78"
    );
}

#[test]
fn formats_dashboard_rows_for_human_price_comparison() {
    let rows = vec![
        DashboardRow {
            symbol: "BTC".to_string(),
            binance_trade_price: Some(73_876.32),
            binance_trade_lag_ms: Some(341),
            binance_mid_price: Some(73_890.20),
            binance_mid_lag_ms: Some(51),
            chainlink_price: Some(73_755.42),
            chainlink_lag_ms: Some(2_039),
            chainlink_relay_lag_ms: Some(1_524),
        },
        DashboardRow {
            symbol: "ETH".to_string(),
            binance_trade_price: Some(2_021.19),
            binance_trade_lag_ms: Some(345),
            binance_mid_price: None,
            binance_mid_lag_ms: None,
            chainlink_price: None,
            chainlink_lag_ms: None,
            chainlink_relay_lag_ms: None,
        },
    ];

    let frame = format_dashboard(&rows, 50, 1_780_185_989_039);

    assert!(frame.contains("refresh=50ms"));
    assert!(frame.contains("SYMBOL"));
    assert!(frame.contains("B_TRADE"));
    assert!(frame.contains("B_MID"));
    assert!(frame.contains("CHAINLINK"));
    assert!(frame.contains("BTC"));
    assert!(frame.contains("73876.32000000"));
    assert!(frame.contains("73890.20000000"));
    assert!(frame.contains("73755.42000000"));
    assert!(frame.contains("-0.1824%"));
    assert!(frame.contains("ETH"));
    assert!(frame.contains("--"));
}

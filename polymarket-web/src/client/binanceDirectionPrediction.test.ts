import { describe, expect, test } from "vitest";
import {
  appendBinanceDirectionSample,
  directionalConfidence,
  estimateBinanceDirectionPrediction
} from "./binanceDirectionPrediction.js";

describe("appendBinanceDirectionSample", () => {
  test("samples Binance prices, throttles updates, caps history, and resets on a new key", () => {
    let history = appendBinanceDirectionSample({ key: "", samples: [] }, "btc-1", { tradePrice: 100 }, 1_000, 2, 250);
    history = appendBinanceDirectionSample(history, "btc-1", { tradePrice: 101 }, 1_100, 2, 250);
    history = appendBinanceDirectionSample(history, "btc-1", { tradePrice: 102 }, 1_300, 2, 250);
    history = appendBinanceDirectionSample(history, "btc-1", { tradePrice: 103 }, 1_600, 2, 250);

    expect(history.samples).toEqual([
      { t: 1_300, tradePrice: 102 },
      { t: 1_600, tradePrice: 103 }
    ]);

    expect(appendBinanceDirectionSample(history, "btc-2", { tradePrice: 200 }, 2_000).samples).toEqual([
      { t: 2_000, tradePrice: 200 }
    ]);
  });

  test("ignores missing Binance trade prices", () => {
    expect(appendBinanceDirectionSample({ key: "", samples: [] }, "btc-1", { tradePrice: null }, 1_000)).toEqual({
      key: "btc-1",
      samples: []
    });
  });
});

describe("estimateBinanceDirectionPrediction", () => {
  const samples = [
    { t: 0, tradePrice: 100 },
    { t: 1_000, tradePrice: 100.2 },
    { t: 2_000, tradePrice: 100.4 },
    { t: 3_000, tradePrice: 100.7 },
    { t: 4_000, tradePrice: 100.9 }
  ];

  test("estimates the up probability without Chainlink data", () => {
    const prediction = estimateBinanceDirectionPrediction(samples, {
      targetPrice: 100,
      targetDigits: 2,
      secondsToExpiry: 30,
      upAsk: 0.61,
      downAsk: 0.41
    });

    expect(prediction?.signal).toBe("UP");
    expect(prediction?.upProbability).toBeGreaterThan(0.5);
    expect(prediction?.distance).toBeCloseTo(0.9);
    expect(prediction?.edgeUp).toBeGreaterThan(0);
    expect(prediction?.edgeDown).toBeLessThan(0);
  });

  test("uses book microprice to adjust the effective price", () => {
    const prediction = estimateBinanceDirectionPrediction(
      [
        { t: 0, tradePrice: 100 },
        { t: 1_000, tradePrice: 100, bidPrice: 99, bidQuantity: 9, askPrice: 101, askQuantity: 1 },
        { t: 2_000, tradePrice: 100, bidPrice: 99, bidQuantity: 9, askPrice: 101, askQuantity: 1 }
      ],
      { targetPrice: 100.5, targetDigits: 2, secondsToExpiry: 10 }
    );

    expect(prediction?.microPrice).toBeCloseTo(100.8);
    expect(prediction?.effectivePrice).toBeCloseTo(101.3);
    expect(prediction?.distance).toBeCloseTo(0.8);
  });

  test("does not report certainty when quiet recent samples understate volatility", () => {
    const quietBtcSamples = Array.from({ length: 32 }, (_, index) => ({
      t: index * 250,
      tradePrice: 74_000.01,
      bidPrice: 74_000,
      bidQuantity: 2,
      askPrice: 74_000.02,
      askQuantity: 2
    }));

    const prediction = estimateBinanceDirectionPrediction(quietBtcSamples, {
      targetPrice: 73_900.26,
      targetDigits: 2,
      secondsToExpiry: 251,
      upAsk: 0.48,
      downAsk: 0.53
    });

    expect(prediction?.signal).toBe("FLAT");
    expect(prediction?.upProbability).toBeCloseTo(0.5);
    expect(prediction?.upProbability).toBeLessThan(0.99);
    expect(prediction?.volPerSqrtSecondUsd).toBeGreaterThanOrEqual(11);
  });

  test("uses the market-start Binance basis instead of raw Binance premium over PTB", () => {
    const premiumSamples = [
      { t: 0, tradePrice: 74_040 },
      { t: 1_000, tradePrice: 74_030 },
      { t: 2_000, tradePrice: 74_005 },
      { t: 3_000, tradePrice: 73_980 }
    ];

    const prediction = estimateBinanceDirectionPrediction(premiumSamples, {
      targetPrice: 73_912.78,
      targetDigits: 2,
      secondsToExpiry: 240,
      upAsk: 0.5,
      downAsk: 0.5
    });

    expect(prediction?.binancePrice).toBeGreaterThan(73_912.78);
    expect(prediction?.distance).toBeCloseTo(-60);
    expect(prediction?.signal).toBe("DOWN");
    expect(prediction?.edgeDown).toBeGreaterThan(0);
  });

  test("returns null until target, time, and enough Binance samples are available", () => {
    expect(estimateBinanceDirectionPrediction(samples.slice(0, 1), { targetPrice: 100, targetDigits: 2, secondsToExpiry: 30 })).toBeNull();
    expect(estimateBinanceDirectionPrediction(samples, { targetPrice: null, targetDigits: 2, secondsToExpiry: 30 })).toBeNull();
    expect(estimateBinanceDirectionPrediction(samples, { targetPrice: 100, targetDigits: 2, secondsToExpiry: null })).toBeNull();
  });
});

describe("directionalConfidence", () => {
  test("reports confidence for the displayed side", () => {
    expect(directionalConfidence("UP", 0.8)).toBeCloseTo(0.8);
    expect(directionalConfidence("DOWN", 0.2)).toBeCloseTo(0.8);
    expect(directionalConfidence("FLAT", 0.49)).toBeCloseTo(0.5);
  });
});

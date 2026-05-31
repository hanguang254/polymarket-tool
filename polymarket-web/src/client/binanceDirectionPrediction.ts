export type DirectionSignal = "UP" | "DOWN" | "FLAT";

export interface BinanceDirectionSample {
  t: number;
  tradePrice: number;
  bidPrice?: number;
  bidQuantity?: number;
  askPrice?: number;
  askQuantity?: number;
}

export interface BinanceDirectionHistory {
  key: string;
  samples: BinanceDirectionSample[];
}

export interface BinanceDirectionSampleInput {
  tradePrice: number | null | undefined;
  bidPrice?: number | null;
  bidQuantity?: number | null;
  askPrice?: number | null;
  askQuantity?: number | null;
}

export interface BinanceDirectionOptions {
  targetPrice: number | null | undefined;
  targetDigits: number;
  secondsToExpiry: number | null | undefined;
  upAsk?: number | null;
  downAsk?: number | null;
  micropriceWeight?: number;
  minSigma?: number;
}

export interface BinanceDirectionPrediction {
  signal: DirectionSignal;
  upProbability: number;
  downProbability: number;
  effectivePrice: number;
  binancePrice: number;
  microPrice: number | null;
  midPrice: number | null;
  distance: number;
  sigmaPerSqrtSecond: number;
  volPerSqrtSecondUsd: number;
  momentumPerSecond: number;
  secondsToExpiry: number;
  edgeUp: number | null;
  edgeDown: number | null;
  sampleCount: number;
}

const DEFAULT_MIN_SIGMA_PER_SQRT_SECOND = 0.00015;
const DEFAULT_PROBABILITY_FLOOR = 0.01;

interface LogStats {
  sigmaPerSqrtSecond: number;
  momentumPerSecond: number;
}

export function appendBinanceDirectionSample(
  history: BinanceDirectionHistory,
  key: string | null | undefined,
  input: BinanceDirectionSampleInput,
  nowMs: number,
  maxSamples = 900,
  sampleMs = 250
): BinanceDirectionHistory {
  const nextKey = key ?? "";
  const base = history.key === nextKey ? history : { key: nextKey, samples: [] };

  if (!nextKey || input.tradePrice === null || input.tradePrice === undefined || !Number.isFinite(input.tradePrice)) {
    return base;
  }

  const last = base.samples[base.samples.length - 1];
  if (last && nowMs - last.t < sampleMs) {
    return base;
  }

  const sample: BinanceDirectionSample = {
    t: nowMs,
    tradePrice: input.tradePrice
  };

  if (isFiniteNumber(input.bidPrice)) sample.bidPrice = input.bidPrice;
  if (isFiniteNumber(input.bidQuantity)) sample.bidQuantity = input.bidQuantity;
  if (isFiniteNumber(input.askPrice)) sample.askPrice = input.askPrice;
  if (isFiniteNumber(input.askQuantity)) sample.askQuantity = input.askQuantity;

  return {
    key: nextKey,
    samples: [...base.samples, sample].slice(-maxSamples)
  };
}

export function estimateBinanceDirectionPrediction(
  samples: BinanceDirectionSample[],
  options: BinanceDirectionOptions
): BinanceDirectionPrediction | null {
  const target = options.targetPrice;
  const secondsToExpiry = options.secondsToExpiry;
  if (
    samples.length < 2 ||
    target === null ||
    target === undefined ||
    !Number.isFinite(target) ||
    target <= 0 ||
    secondsToExpiry === null ||
    secondsToExpiry === undefined ||
    !Number.isFinite(secondsToExpiry) ||
    secondsToExpiry <= 0
  ) {
    return null;
  }

  const current = samples[samples.length - 1];
  if (!Number.isFinite(current.tradePrice) || current.tradePrice <= 0) {
    return null;
  }

  const micro = microPrice(current);
  const mid = midPrice(current);
  const microAdjustment = micro !== null && mid !== null ? (options.micropriceWeight ?? 1) * (micro - mid) : 0;
  const rawEffectivePrice = Math.max(Number.EPSILON, current.tradePrice + microAdjustment);
  const startPrice = Math.max(Number.EPSILON, samples[0].tradePrice);
  const effectivePrice = Math.max(Number.EPSILON, target + (rawEffectivePrice - startPrice));
  const stats = estimateLogStats(samples);
  const tickSigma = (10 ** -options.targetDigits / rawEffectivePrice) * 5;
  const minSigma = options.minSigma ?? Math.max(DEFAULT_MIN_SIGMA_PER_SQRT_SECOND, tickSigma);
  const sigma = Math.max(stats.sigmaPerSqrtSecond, minSigma);
  const horizon = Math.max(0.25, secondsToExpiry);
  const distanceLog = Math.log(effectivePrice / target);
  const z = (distanceLog + stats.momentumPerSecond * horizon) / (sigma * Math.sqrt(horizon));
  const upProbability = clamp(normalCdf(z), DEFAULT_PROBABILITY_FLOOR, 1 - DEFAULT_PROBABILITY_FLOOR);
  const downProbability = 1 - upProbability;
  const signal = upProbability >= 0.55 ? "UP" : upProbability <= 0.45 ? "DOWN" : "FLAT";

  return {
    signal,
    upProbability,
    downProbability,
    effectivePrice,
    binancePrice: current.tradePrice,
    microPrice: micro,
    midPrice: mid,
    distance: effectivePrice - target,
    sigmaPerSqrtSecond: sigma,
    volPerSqrtSecondUsd: sigma * effectivePrice,
    momentumPerSecond: stats.momentumPerSecond,
    secondsToExpiry: horizon,
    edgeUp: isFiniteNumber(options.upAsk) ? upProbability - options.upAsk : null,
    edgeDown: isFiniteNumber(options.downAsk) ? downProbability - options.downAsk : null,
    sampleCount: samples.length
  };
}

export function directionalConfidence(signal: DirectionSignal, upProbability: number): number {
  if (signal === "UP") {
    return upProbability;
  }
  if (signal === "DOWN") {
    return 1 - upProbability;
  }
  return 0.5;
}

function estimateLogStats(samples: BinanceDirectionSample[]): LogStats {
  let totalSeconds = 0;
  let sumSquaredReturns = 0;
  const first = samples[0];
  const last = samples[samples.length - 1];

  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    const dt = (current.t - previous.t) / 1_000;
    if (dt <= 0 || previous.tradePrice <= 0 || current.tradePrice <= 0) {
      continue;
    }

    const logReturn = Math.log(current.tradePrice / previous.tradePrice);
    sumSquaredReturns += logReturn * logReturn;
    totalSeconds += dt;
  }

  const elapsedSeconds = Math.max(1e-9, (last.t - first.t) / 1_000);
  const momentumPerSecond = first.tradePrice > 0 && last.tradePrice > 0 ? Math.log(last.tradePrice / first.tradePrice) / elapsedSeconds : 0;
  const sigmaPerSqrtSecond = totalSeconds > 0 ? Math.sqrt(sumSquaredReturns / totalSeconds) : 0;

  return {
    sigmaPerSqrtSecond,
    momentumPerSecond
  };
}

function microPrice(sample: BinanceDirectionSample): number | null {
  if (
    !isFiniteNumber(sample.bidPrice) ||
    !isFiniteNumber(sample.bidQuantity) ||
    !isFiniteNumber(sample.askPrice) ||
    !isFiniteNumber(sample.askQuantity)
  ) {
    return null;
  }

  const totalQuantity = sample.bidQuantity + sample.askQuantity;
  if (totalQuantity <= 0) {
    return null;
  }

  return (sample.askPrice * sample.bidQuantity + sample.bidPrice * sample.askQuantity) / totalQuantity;
}

function midPrice(sample: BinanceDirectionSample): number | null {
  if (!isFiniteNumber(sample.bidPrice) || !isFiniteNumber(sample.askPrice)) {
    return null;
  }
  return (sample.bidPrice + sample.askPrice) / 2;
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

function erf(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x));
  return sign * y;
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

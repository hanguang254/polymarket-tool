import { describe, expect, test } from "vitest";
import { formatMarketCountdown } from "./marketCountdown.js";

describe("formatMarketCountdown", () => {
  test("formats a short market countdown as minutes and seconds", () => {
    expect(formatMarketCountdown("2026-05-31T04:35:00.000Z", Date.parse("2026-05-31T04:30:33.000Z"))).toEqual({
      label: "04:27",
      secondsLeft: 267,
      urgent: false,
      done: false
    });
  });

  test("marks the countdown as urgent in the last thirty seconds", () => {
    expect(formatMarketCountdown("2026-05-31T04:35:00.000Z", Date.parse("2026-05-31T04:34:45.000Z"))).toMatchObject({
      label: "00:15",
      urgent: true,
      done: false
    });
  });

  test("clamps ended markets to zero", () => {
    expect(formatMarketCountdown("2026-05-31T04:35:00.000Z", Date.parse("2026-05-31T04:36:00.000Z"))).toEqual({
      label: "00:00",
      secondsLeft: 0,
      urgent: true,
      done: true
    });
  });
});

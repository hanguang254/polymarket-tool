import { describe, expect, test } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  test("uses a fast order book poll fallback for quote buttons", () => {
    expect(loadConfig({}).orderBookPollMs).toBe(250);
  });

  test("allows explicit faster order book polling with a 100ms floor", () => {
    expect(loadConfig({ ORDERBOOK_POLL_MS: "100" }).orderBookPollMs).toBe(100);
    expect(loadConfig({ ORDERBOOK_POLL_MS: "50" }).orderBookPollMs).toBe(100);
  });
});

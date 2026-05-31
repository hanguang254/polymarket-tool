import { describe, expect, test, vi } from "vitest";
import { fetchPolyEdgePositions, normalizeMarketOrdersPayload, normalizePositionsPayload } from "./positions.js";

describe("normalizePositionsPayload", () => {
  test("maps active PolyEdge trader markets into display positions", () => {
    const positions = normalizePositionsPayload({
      history: [
        {
          market: {
            id: 1858809,
            question: "Bitcoin Up or Down?",
            resolved_at: "",
            tags: ["crypto", "15M"]
          },
          pnl: "1250000",
          roi: 12.5,
          volume: "10000000",
          last_trade_at: "2026-05-31T01:00:00Z"
        }
      ],
      total_count: 1
    });

    expect(positions).toEqual({
      totalCount: 1,
      positions: [
        {
          marketId: "1858809",
          question: "Bitcoin Up or Down?",
          tags: ["crypto", "15M"],
          pnlUsdc: 1.25,
          roiPct: 12.5,
          volumeUsdc: 10,
          lastTradeAt: "2026-05-31T01:00:00Z",
          exposures: []
        }
      ]
    });
  });

  test("filters out ended PolyEdge markets that are still returned as active", () => {
    const positions = normalizePositionsPayload(
      {
        history: [
          {
            market: {
              id: 1,
              question: "Current Bitcoin Up or Down?",
              end_date: "2026-05-31T04:05:00Z",
              resolved_at: ""
            },
            pnl: "0",
            roi: 0,
            volume: "5000000",
            last_trade_at: "2026-05-31T04:03:08Z"
          },
          {
            market: {
              id: 2,
              question: "Old BNB Up or Down?",
              end_date: "2026-05-29T18:15:00Z",
              resolved_at: ""
            },
            pnl: "0",
            roi: 0,
            volume: "2450000",
            last_trade_at: "2026-05-29T18:16:45Z"
          },
          {
            market: {
              id: 3,
              question: "Resolved Solana Up or Down?",
              end_date: "2026-05-31T04:05:00Z",
              resolved_at: "2026-05-31T04:05:30Z"
            },
            pnl: "0",
            roi: 0,
            volume: "7059998",
            last_trade_at: "2026-05-31T04:04:47Z"
          }
        ],
        total_count: 3
      },
      { nowMs: Date.parse("2026-05-31T04:04:00Z") }
    );

    expect(positions.totalCount).toBe(3);
    expect(positions.positions.map((position) => position.question)).toEqual(["Current Bitcoin Up or Down?"]);
  });
});

describe("normalizeMarketOrdersPayload", () => {
  test("groups fills by token and calculates net cost", () => {
    expect(
      normalizeMarketOrdersPayload({
        orders: [
          {
            side: "BUY",
            outcome: "Up",
            price: "500000",
            shares: "20000000",
            usdc: "10000000",
            token_id: "token-up"
          },
          {
            side: "SELL",
            outcome: "Up",
            price: "600000",
            shares: "5000000",
            usdc: "3000000",
            token_id: "token-up"
          }
        ]
      })
    ).toEqual([
      {
        tokenId: "token-up",
        outcome: "Up",
        shares: 15,
        costUsdc: 10,
        proceedsUsdc: 3,
        netCostUsdc: 7
      }
    ]);
  });
});

describe("fetchPolyEdgePositions", () => {
  test("returns disabled state when api key or trader address is missing", async () => {
    await expect(
      fetchPolyEdgePositions({
        apiKey: "",
        traderAddress: "0xabc",
        host: "https://api.polyedge.dev"
      })
    ).resolves.toEqual({ enabled: false, reason: "missing_api_key", positions: [], totalCount: 0 });

    await expect(
      fetchPolyEdgePositions({
        apiKey: "key",
        traderAddress: "",
        host: "https://api.polyedge.dev"
      })
    ).resolves.toEqual({ enabled: false, reason: "missing_trader_address", positions: [], totalCount: 0 });
  });

  test("calls PolyEdge with X-PolyEdge-Key and active market filter", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ history: [], total_count: 0 })
    });

    await fetchPolyEdgePositions(
      {
        apiKey: " secret ",
        traderAddress: "0x4979955b2e25349b33563ab87daa4b1d237ebd15",
        host: "https://api.polyedge.dev"
      },
      fetcher
    );

    expect(fetcher).toHaveBeenCalledWith(
      "https://api.polyedge.dev/v1/traders/0x4979955b2e25349b33563ab87daa4b1d237ebd15/markets?limit=20&is_active=true",
      {
        cache: "no-store",
        headers: {
          "X-PolyEdge-Key": "secret"
        }
      }
    );
  });

  test("enriches active positions with per-market order exposure", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          history: [
            {
              market: {
                id: 1858809,
                question: "Bitcoin Up or Down?",
                end_date: "2099-01-01T00:00:00Z",
                resolved_at: ""
              },
              pnl: "0",
              roi: 0,
              volume: "10000000",
              last_trade_at: "2026-05-31T01:00:00Z"
            }
          ],
          total_count: 1
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          orders: [
            {
              side: "BUY",
              outcome: "Down",
              price: "750000",
              shares: "13333333",
              usdc: "10000000",
              token_id: "token-down"
            }
          ]
        })
      });

    await expect(
      fetchPolyEdgePositions(
        {
          apiKey: "secret",
          traderAddress: "0x4979955b2e25349b33563ab87daa4b1d237ebd15",
          host: "https://api.polyedge.dev"
        },
        fetcher
      )
    ).resolves.toMatchObject({
      enabled: true,
      positions: [
        {
          marketId: "1858809",
          exposures: [
            {
              tokenId: "token-down",
              outcome: "Down",
              shares: 13.333333,
              netCostUsdc: 10
            }
          ]
        }
      ]
    });
  });

  test("explains 401 responses as API key authentication failures", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "Invalid or missing API key." })
    } as Response);

    await expect(
      fetchPolyEdgePositions(
        {
          apiKey: "bad-key",
          traderAddress: "0x4979955b2e25349b33563ab87daa4b1d237ebd15",
          host: "https://api.polyedge.dev"
        },
        fetcher
      )
    ).rejects.toThrow(/POLYEDGE_API_KEY.*X-PolyEdge-Key/);
  });
});

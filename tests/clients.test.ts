import { createRequire } from "node:module";
import BN from "bn.js";
import { Keypair, type Connection } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchLiquidityEvents,
  fetchPoolOhlcv,
  fetchPoolOhlcvPaged,
  fetchPoolTradesRange,
} from "../src/server/coingecko";
import {
  fetchPythProEquityPrice,
  fetchYahooEquityBars,
  getLastRegularCloseAt,
  getLatestExtendedPrintAt,
} from "../src/server/equity-ref";
import { fetchMeteoraPool } from "../src/server/meteora-api";
import { fetchDlmmOwnerPositions } from "../src/solana/meteora-dlmm";

const fetchMock = vi.fn<typeof fetch>();
const seconds = (iso: string) => Date.parse(iso) / 1000;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("COINGECKO_API_KEY", "test-only-key");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Meteora DLMM position reads", () => {
  it("returns only positions with liquidity, using UI prices and exact base-unit withdrawal amounts", async () => {
    const sdk = createRequire(import.meta.url)("@meteora-ag/dlmm") as { create: (...args: unknown[]) => unknown };
    const owner = Keypair.generate().publicKey;
    const publicKey = Keypair.generate().publicKey;
    const pool = Keypair.generate().publicKey;
    const positionData = {
      lowerBinId: 0, upperBinId: 1, totalXAmount: "9007199254740993.5", totalYAmount: "0",
      totalXAmountExcludeTransferFee: new BN("9007199254740992"), totalYAmountExcludeTransferFee: new BN(0),
      lastUpdatedAt: new BN(1_760_000_000), positionBinData: [{ positionLiquidity: "10" }],
    };
    const getPositionsByUserAndLbPair = vi.fn().mockResolvedValue({ userPositions: [
      { publicKey, positionData },
      { publicKey: Keypair.generate().publicKey, positionData: { ...positionData, positionBinData: [{ positionLiquidity: "0" }] } },
    ] });
    const create = vi.spyOn(sdk, "create").mockResolvedValue({
      lbPair: { binStep: 100 }, fromPricePerLamport: (price: number) => String(price * 1000), getPositionsByUserAndLbPair,
    });
    const connection = { rpcEndpoint: "https://example.com/private?secret=example" } as Connection;
    const result = await fetchDlmmOwnerPositions(pool.toBase58(), owner, connection);

    expect(create).toHaveBeenCalledWith(connection, pool);
    expect(getPositionsByUserAndLbPair).toHaveBeenCalledWith(owner);
    expect(result.endpoint).toBe("https://example.com");
    expect(result.data).toEqual([{
      publicKey, lowerBinId: 0, upperBinId: 1, lowerPrice: 1000, upperPrice: 1010,
      totalXAmount: "9007199254740993.5", totalYAmount: "0", withdrawableXAmount: 9_007_199_254_740_992n,
      withdrawableYAmount: 0n, lastUpdatedAt: 1_760_000_000,
    }]);
  });
});

describe("CoinGecko Pro", () => {
  it("returns DLMM's documented liquidity-events availability with provenance", async () => {
    const note = "Liquidity events are not tracked for this network or DEX.";
    fetchMock.mockResolvedValueOnce(Response.json({ status: { error_message: note } }, { status: 400 }));

    const result = await fetchLiquidityEvents("pool", { kind: "remove", perPage: 5 });

    expect(result).toEqual({
      supported: false,
      status: 400,
      events: [],
      note,
      endpoint: "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/pool/liquidity_events?kind=remove&per_page=5",
      fetchedAt: expect.any(String),
    });
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ "x-cg-pro-api-key": "test-only-key" });
  });

  it("surfaces other bad requests without copying credential-bearing details", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      status: { error_message: "Invalid request with test-only-key" },
    }, { status: 400 }));

    await expect(fetchLiquidityEvents("pool")).rejects.toThrow(/^pro-api\.coingecko\.com returned HTTP 400$/);
  });

  it("retries rate limiting and server errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetchMock.mockResolvedValueOnce(ohlcvResponse([]));

    await expect(fetchPoolOhlcv("pool", "hour")).resolves.toMatchObject({ data: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries transient network timeouts and failures", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    fetchMock.mockResolvedValueOnce(ohlcvResponse([]));

    await expect(fetchPoolOhlcv("pool", "hour")).resolves.toMatchObject({ data: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  function ohlcvResponse(rows: number[][]): Response {
    return Response.json({ data: { attributes: { ohlcv_list: rows } } });
  }

  it("parses ascending candles, preserves USD volume, and passes OHLCV query options", async () => {
    fetchMock.mockResolvedValueOnce(ohlcvResponse([
      [7200, 3, 5, 2, 4, 250],
      [3600, 2, 4, 1, 3, 100],
    ]));

    const result = await fetchPoolOhlcv("pool", "hour", {
      aggregate: 1,
      limit: 2,
      beforeTimestamp: 9000,
      currency: "usd",
      token: "quote",
      includeEmptyIntervals: false,
    });

    expect(result.data).toEqual([
      { ts: 3600, open: 2, high: 4, low: 1, close: 3, volumeUsd: 100 },
      { ts: 7200, open: 3, high: 5, low: 2, close: 4, volumeUsd: 250 },
    ]);
    const url = new URL(result.endpoint);
    expect(url.pathname).toBe("/api/v3/onchain/networks/solana/pools/pool/ohlcv/hour");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      aggregate: "1", limit: "2", before_timestamp: "9000", currency: "usd",
      token: "quote", include_empty_intervals: "false",
    });
  });

  it("pages before the oldest candle and preserves token-denominated volume", async () => {
    fetchMock.mockResolvedValueOnce(ohlcvResponse([[7200, 3, 5, 2, 4, 10], [3600, 2, 4, 1, 3, 20]]));
    fetchMock.mockResolvedValueOnce(ohlcvResponse([[3600, 2, 4, 1, 3, 20], [1, 1, 3, 1, 2, 30]]));

    const result = await fetchPoolOhlcvPaged("pool", "hour", {
      limit: 2, currency: "token", maxPages: 2,
    });

    expect(result.data.map(({ ts, volumeToken }) => [ts, volumeToken])).toEqual([[1, 30], [3600, 20], [7200, 10]]);
    const secondUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(secondUrl.searchParams.get("before_timestamp")).toBe("3599");
  });

  it("maps buy and sell amounts to the base and quote tokens across trade pages", async () => {
    const ts = "2026-11-25T14:30:00.000Z";
    const common = { tx_from_address: "sender", block_timestamp: ts, volume_in_usd: "100" };
    fetchMock.mockResolvedValueOnce(Response.json({
      data: [{ attributes: {
        ...common, kind: "buy", tx_hash: "buy", to_token_amount: "2",
        from_token_amount: "100", price_to_in_usd: "50", price_from_in_usd: "1",
      } }],
      meta: { next_cursor: "opaque+/=" },
    }));
    fetchMock.mockResolvedValueOnce(Response.json({
      data: [{ attributes: {
        ...common, kind: "sell", tx_hash: "sell", from_token_amount: "2",
        to_token_amount: "100", price_from_in_usd: "50", price_to_in_usd: "1",
      } }],
      meta: { next_cursor: null },
    }));

    const result = await fetchPoolTradesRange("pool", seconds(ts) - 60, seconds(ts));
    expect(result.data).toEqual(["buy", "sell"].map((kind) => ({
      ts: seconds(ts), kind, txHash: kind, fromAddress: "sender",
      baseAmount: 2, quoteAmount: 100, priceUsd: 50, volumeUsd: 100,
    })));
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).searchParams.get("cursor")).toBe("opaque+/=");
  });
});

describe("Meteora Data API", () => {
  it("reads nested pool configuration and USD metrics from the live response shape", async () => {
    const tokenX = { address: "x", symbol: "SOL", decimals: 9 };
    const tokenY = { address: "y", symbol: "USDC", decimals: 6 };
    fetchMock.mockResolvedValueOnce(Response.json({
      address: "pool",
      name: "SOL-USDC",
      pool_config: { bin_step: 4, base_fee_pct: 0.04, protocol_fee_pct: 5 },
      dynamic_fee_pct: 0.002,
      current_price: 59.14,
      tvl: 2_000_000,
      volume: { "24h": 500_000 },
      fees: { "24h": 250 },
      token_x: tokenX,
      token_y: tokenY,
    }));

    expect(await fetchMeteoraPool("pool")).toEqual({
      data: {
        address: "pool", name: "SOL-USDC", binStep: 4,
        baseFeePct: 0.04, protocolFeePct: 5, dynamicFeePct: 0.002,
        currentPrice: 59.14, tvlUsd: 2_000_000, volume24hUsd: 500_000, fees24hUsd: 250,
        tokenX, tokenY,
      },
      endpoint: "https://dlmm.datapi.meteora.ag/pools/pool",
      fetchedAt: expect.any(String),
    });
  });
});

describe("equity reference prices", () => {
  it("classifies Yahoo bars and anchors on the completed regular close across Thanksgiving", async () => {
    const regular = "2026-11-25T20:30:00Z";
    const post = "2026-11-25T21:00:00Z";
    const pre = "2026-11-27T14:00:00Z";
    const earlyClose = "2026-11-27T17:30:00Z";
    const earlyPost = "2026-11-27T18:00:00Z";
    const timestamps = [regular, post, "2026-11-26T16:00:00Z", pre, earlyClose, earlyPost, "2026-11-27T19:00:00Z"];
    const quote = [100, 101, 102, 103, 104, 105, null];
    fetchMock.mockResolvedValueOnce(Response.json({
      chart: { result: [{
        timestamp: timestamps.map(seconds),
        indicators: { quote: [{ open: quote, high: quote, low: quote, close: quote }] },
      }] },
    }));

    const result = await fetchYahooEquityBars("amzn");
    expect(result.endpoint).toBe("https://query1.finance.yahoo.com/v8/finance/chart/AMZN?interval=1h&range=1y&includePrePost=true");
    expect(result.data.map(({ session, ts }) => [session, ts])).toEqual([
      ["regular", seconds(regular)],
      ["post", seconds(post)],
      ["pre", seconds(pre)],
      ["regular", seconds(earlyClose)],
      ["post", seconds(earlyPost)],
    ]);
    expect(getLastRegularCloseAt(result.data, seconds("2026-11-25T20:55:00Z"))).toBeNull();
    expect(getLastRegularCloseAt(result.data, seconds("2026-11-26T20:00:00Z"))?.close).toBe(100);
    expect(getLastRegularCloseAt(result.data, seconds(earlyPost))?.close).toBe(104);
    expect(getLatestExtendedPrintAt(result.data, seconds("2026-11-27T14:15:00Z"))?.close).toBe(101);
    expect(getLatestExtendedPrintAt(result.data, seconds("2026-11-27T14:30:00Z"))?.close).toBe(103);
    expect(getLatestExtendedPrintAt(result.data, seconds("2026-11-27T19:00:00Z"))?.close).toBe(105);
  });

  it("does not call Pyth when no key is configured", async () => {
    vi.stubEnv("PYTH_API_KEY", undefined);
    await expect(fetchPythProEquityPrice(1304)).resolves.toEqual({ configured: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the configured Pyth Pro feed and applies the price exponent", async () => {
    vi.stubEnv("PYTH_API_KEY", "test-pyth-key");
    fetchMock.mockResolvedValueOnce(Response.json({
      parsed: {
        timestampUs: "1795788000000000",
        priceFeeds: [{ priceFeedId: 1304, price: "11025", exponent: -2 }],
      },
    }));

    const result = await fetchPythProEquityPrice(1304);
    expect(result).toMatchObject({
      configured: true,
      data: { feedId: 1304, priceUsd: 110.25, ts: 1795788000 },
      endpoint: "https://pyth-lazer.dourolabs.app/v1/latest_price",
    });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.headers).toMatchObject({ authorization: "Bearer test-pyth-key" });
    expect(JSON.parse(String(init?.body)).priceFeedIds).toEqual([1304]);
  });
});

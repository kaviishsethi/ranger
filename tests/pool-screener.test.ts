import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../src/app/api/pools/discover/route";
import { TRACKED_POOLS } from "../src/lib/pools";
import { screenPoolsByMint, screenTrackedPoolsFromSnapshot } from "../src/server/pool-screener";

const [sol] = TRACKED_POOLS;
const mint = sol.tokenX.address;
const resource = {
  id: `solana_${sol.address}`, type: "pool", attributes: { address: sol.address, name: sol.name,
    pool_created_at: "2026-01-01T00:00:00Z", reserve_in_usd: "2000000" },
  relationships: { dex: { data: { id: "meteora" } } },
};
const token = (token: typeof sol.tokenX) => ({ address: token.address, symbol: token.symbol, decimals: token.decimals });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("pool discovery", () => {
  it("screens all tracked pools with measured fees, capacity, venue support and source citations", () => {
    const snapshot = screenTrackedPoolsFromSnapshot();
    expect(snapshot.pools).toHaveLength(11);
    const nvda = snapshot.pools.find(({ poolName }) => poolName === "NVDAx / SOL");
    expect(nvda).toMatchObject({ tier: "recommended", feeToLvrRatio: 1.28, exitCapacityUsd: 65_739, recommendedCapitalUsd: 10_000 });
    expect(nvda?.sources.some(({ source, endpoint, fetchedAt }) =>
      source === "meteora" && endpoint.includes(nvda.poolAddress) && Number.isFinite(Date.parse(fetchedAt)))).toBe(true);
    const collapse = snapshot.pools.find(({ poolName }) => poolName === "MELANIA / TRUMP");
    expect(collapse).toMatchObject({ tier: "avoid", recommendedCapitalUsd: 0, liquidityEventsSupported: false });
    expect(collapse?.flags).toEqual(expect.arrayContaining(["known_dead", "drought_chronic", "thin_tvl", "exit_cost_high"]));
    const pro = snapshot.pools.find(({ poolName }) => poolName.includes("Pro #1"));
    expect(pro).toMatchObject({ liquidityEventsSupported: true, tier: "avoid" });
    expect(pro?.flags).toEqual(expect.arrayContaining(["short_history", "liquidity_outflow"]));
  });

  it("filters snapshot mint discovery, keeps legacy API data and paginates deterministically", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("COINGECKO_API_KEY", "");
    const first = await screenPoolsByMint({ mint, page: 1, mode: "auto" });
    expect(first.screening).toMatchObject({ mode: "snapshot", fallbackReason: "coingecko_key_missing" });
    expect(first.pools.some(({ attributes }) => attributes.address === sol.address)).toBe(true);
    expect(first.pools).toHaveLength(first.screening.pools.length);
    expect(first.included.length).toBeGreaterThan(0);
    const second = await screenPoolsByMint({ mint, page: 2, mode: "snapshot" });
    expect(second.pools).toEqual([]);
    expect(second.screening.pools).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    const stocks = await GET(new Request("http://localhost/api/pools/discover?mode=snapshot"));
    expect((await stocks.json()).screening.pools.map((p: { poolName: string }) => p.poolName).sort())
      .toEqual(["NVDAx / SOL", "NVDAx / USDC"]);
    const response = await GET(new Request("http://localhost/api/pools/discover?scope=tracked"));
    expect((await response.json()).screening.pools).toHaveLength(11);
  });

  it("enriches a live Meteora result from CoinGecko, preserving unrecognized legacy rows", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "test-key");
    const now = Math.floor(Date.now() / 3_600_000) * 3600;
    const rows = Array.from({ length: 720 }, (_, i) => [now - (720 - i) * 3600, 100, 100.01, 99.99, 100 + i / 1000, 300_000]);
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      if (url.includes("/tokens/")) return Response.json({ data: [resource, {
        ...resource, id: "other", attributes: { ...resource.attributes, address: "other" },
        relationships: { dex: { data: { id: "other-dex" } } },
      }], included: [] });
      if (url.includes("/ohlcv/hour")) return Response.json({ data: { attributes: { ohlcv_list: rows } } });
      if (url.includes("/liquidity_events")) return Response.json({ status: {
        error_message: "Liquidity events are not tracked for this network or DEX.",
      } }, { status: 400 });
      if (url.startsWith("https://dlmm.datapi.meteora.ag")) return Response.json({
        address: sol.address, name: sol.name, pool_config: { bin_step: 1, base_fee_pct: 0.01, protocol_fee_pct: 5 },
        dynamic_fee_pct: 0.01, current_price: 100, tvl: 2_000_000, volume: { "24h": 250000 },
        fees: { "24h": 100 }, token_x: token(sol.tokenX), token_y: token(sol.tokenY),
      });
      throw new Error(`Unexpected mock URL ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const result = await screenPoolsByMint({ mint, page: 1, mode: "live" });
    expect(result.pools.map(({ dexId }) => dexId)).toEqual(["meteora", "other-dex"]);
    expect(result.screening.pools).toHaveLength(1);
    expect(result.screening.pools[0]).toMatchObject({
      poolAddress: sol.address, tier: "recommended", realCandleCoveragePct: 100, liquidityEventsSupported: false,
    });
    expect(result.screening.pools[0].sources.map(({ label }) => label)).toEqual([
      "token_pools", "ohlcv_usd", "pool_configuration", "liquidity_events",
    ]);
  });

  it("never recommends capital on sparse synthetic candle coverage and preserves live rows on enrichment timeout", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "test-key");
    const now = Math.floor(Date.now() / 3_600_000) * 3600;
    // Only 31 real candles across a 720-hour window (<5% real coverage): must not be recommended and must get $0 size.
    const sparse = Array.from({ length: 31 }, (_, i) => [now - (720 - i * 24) * 3600, 100, 100.01, 99.99, 100 + i / 1000, 300_000]);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/tokens/")) return Response.json({ data: [resource], included: [] });
      if (url.includes("/ohlcv/hour")) return Response.json({ data: { attributes: { ohlcv_list: sparse } } });
      if (url.includes("/liquidity_events")) return Response.json({}, { status: 400 });
      if (url.startsWith("https://dlmm.datapi.meteora.ag")) return Response.json({
        address: sol.address, name: sol.name, pool_config: { bin_step: 1, base_fee_pct: 0.01, protocol_fee_pct: 5 },
        dynamic_fee_pct: 0.01, current_price: 100, tvl: 2_000_000, volume: { "24h": 250000 },
        fees: { "24h": 100 }, token_x: token(sol.tokenX), token_y: token(sol.tokenY),
      });
      throw new Error(`Unexpected mock URL ${url}`);
    }));
    const result = await screenPoolsByMint({ mint, page: 1, mode: "live" });
    expect(result.screening.pools[0]).toMatchObject({ tier: "watchlist", recommendedCapitalUsd: 0 });
    expect(result.screening.pools[0].flags).toContain("stale_prints");

    // When Meteora enrichment fails in auto mode, live CoinGecko venue rows stay preserved while screening falls back.
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/tokens/")) return Response.json({ data: [resource, {
        ...resource, id: "other", attributes: { ...resource.attributes, address: "other" },
        relationships: { dex: { data: { id: "raydium" } } },
      }], included: [] });
      return Response.json({}, { status: 500 });
    }));
    const fallback = await screenPoolsByMint({ mint, page: 1, mode: "auto" });
    expect(fallback.pools.map(({ dexId }) => dexId)).toEqual(["meteora", "raydium"]);
    expect(fallback.screening).toMatchObject({ mode: "snapshot", fallbackReason: "live_enrichment_unavailable" });
  });

  it("falls back on live HTTP failures in auto mode and propagates cancellation into fetch", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 401 })));
    const result = await screenPoolsByMint({ mint, page: 1, mode: "auto" });
    expect(result.screening.fallbackReason).toBe("live_discovery_unavailable");
    let fetchSignal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      fetchSignal = init.signal;
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    })));
    const controller = new AbortController();
    const query = screenPoolsByMint({ mint, page: 1, mode: "auto" }, controller.signal);
    const rejected = expect(query).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(fetchSignal?.aborted).toBe(true);
  });
});

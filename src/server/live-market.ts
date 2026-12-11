import { decodeDlmmProBaseFee, dlmmProLpFeeRate, lpFeeRateFromMeteora } from "../engine/lp-math";
import { resolveEffectivePolicy } from "../engine/policy";
import type { EvidenceItem, MarketFrame, PolicyConfig, PoolDescriptor, RunMode, SourceProvenance } from "../lib/types";
import { buildPairBars } from "../replay/runner";
import { fetchJupiterQuote } from "../solana/jupiter";
import { fetchDlmmProOnchainState } from "../solana/meteora-dlmm-pro";
import { createSolanaConnection } from "../solana/rpc";
import { fetchCoinInsights, fetchLiquidityEvents, fetchPoolMeta, fetchPoolOhlcv, fetchPoolTrades } from "./coingecko";
import { fetchYahooEquityBars, getLastRegularCloseAt, getLatestExtendedPrintAt } from "./equity-ref";
import { readNumber, readObject, readString } from "./http";
import { fetchMeteoraPool } from "./meteora-api";

const hour = 3600;
const insightCoinIds: Record<string, string> = {
  SOL: "solana", USDC: "usd-coin", cbBTC: "coinbase-wrapped-btc", TRUMP: "official-trump", MELANIA: "melania-meme",
};
const quoteConversionRates: Record<string, number> = { USDC: 0, SOL: 0.0005 };

function provenance({ endpoint, fetchedAt }: SourceProvenance) {
  return { endpoint, fetchedAt };
}

export async function fetchFeeConfig(pool: PoolDescriptor, signal?: AbortSignal) {
  const quoteConversionRate = quoteConversionRates[pool.tokenY.symbol] ?? 0.003;
  try {
    const classic = await fetchMeteoraPool(pool.address, signal);
    const { address, tokenX, tokenY, tvlUsd, currentPrice, binStep, baseFeePct, protocolFeePct, dynamicFeePct } = classic.data;
    if (address !== pool.address || tokenX.address !== pool.tokenX.address || tokenY.address !== pool.tokenY.address ||
        tokenX.decimals !== pool.tokenX.decimals || tokenY.decimals !== pool.tokenY.decimals) {
      throw new Error("Meteora pool identity mismatch");
    }
    return {
      source: provenance(classic), tvlUsd, currentPrice,
      fees: {
        binStep, quoteConversionRate, swapFeeRate: Math.max(baseFeePct, dynamicFeePct) / 100,
        lpFeeRate: lpFeeRateFromMeteora(baseFeePct, protocolFeePct),
        detail: `Meteora base fee ${baseFeePct}%, current fee ${dynamicFeePct}%, protocol share ${protocolFeePct}%`,
      },
    };
  } catch (error) {
    if (pool.dex !== "meteora-dlmm-pro" || !(error instanceof Error) ||
        error.message !== "dlmm.datapi.meteora.ag returned HTTP 404") throw error;
  }

  const pro = await fetchDlmmProOnchainState(pool.address, createSolanaConnection(signal)).catch(() => {
    signal?.throwIfAborted();
    throw new Error("Solana RPC could not read the DLMM Pro pool");
  });
  if (pro.data.tokenXMint !== pool.tokenX.address || pro.data.tokenYMint !== pool.tokenY.address) {
    throw new Error("DLMM Pro pool identity mismatch");
  }
  const fee = decodeDlmmProBaseFee(pro.data.feeConfig.baseFee);
  const rawPrice = (Number(pro.data.sqrtPrice) / 2 ** 64) ** 2;
  return {
    source: provenance(pro), tvlUsd: null,
    currentPrice: rawPrice * 10 ** (pool.tokenX.decimals - pool.tokenY.decimals),
    fees: {
      binStep: 1, tickSpacing: pro.data.tickSpacing, quoteConversionRate,
      swapFeeRate: fee.steadyFeeRate, lpFeeRate: dlmmProLpFeeRate(fee.steadyFeeRate),
      detail: `DLMM Pro onchain base fee mode ${fee.mode}: steady ${Math.round(fee.steadyFeeNumerator)}/1e9, 10% protocol share`,
    },
  };
}

export function atomicTokenAmount(amount: number, decimals: number) {
  const units = Math.floor(amount * 10 ** decimals);
  if (!Number.isSafeInteger(units) || units < 0) throw new Error("Token amount is outside the supported precision");
  return BigInt(units);
}

export function createLiveMarketReader(ts: number, policy: PolicyConfig) {
  const equityCache = new Map<string, ReturnType<typeof fetchYahooEquityBars>>();
  let insights: ReturnType<typeof fetchCoinInsights> | undefined;
  const quoteCache = new Map<string, ReturnType<typeof fetchJupiterQuote>>();

  return async function readLiveMarket(pool: PoolDescriptor, mode: RunMode) {
    const effective = resolveEffectivePolicy(policy, pool.address);
    const options = {
      limit: Math.max(50, effective.volatilityLookbackHours + 2),
      beforeTimestamp: ts - 1,
      includeEmptyIntervals: true,
    };
    const ticker = pool.equityTicker;
    if (ticker && !equityCache.has(ticker)) equityCache.set(ticker, fetchYahooEquityBars(ticker));
    insights ??= fetchCoinInsights(undefined, 20);
    const [meta, usd, pair, trades, liquidity, meteora, equity, notes] = await Promise.all([
      fetchPoolMeta(pool.address),
      fetchPoolOhlcv(pool.address, "hour", options),
      pool.pairInUsd ? undefined : fetchPoolOhlcv(pool.address, "hour", { ...options, currency: "token", token: "base" }),
      fetchPoolTrades(pool.address),
      fetchLiquidityEvents(pool.address),
      fetchFeeConfig(pool),
      ticker ? equityCache.get(ticker) : undefined,
      insights.catch(() => undefined),
    ]);

    const relationship = (field: string) => readObject(readObject(meta.data.relationships?.[field], field).data, field).id;
    if (meta.data.attributes.address !== pool.address ||
        relationship("base_token") !== `solana_${pool.tokenX.address}` ||
        relationship("quote_token") !== `solana_${pool.tokenY.address}` ||
        relationship("dex") !== (pool.dex === "meteora-dlmm" ? "meteora" : pool.dex)) {
      throw new Error("CoinGecko pool identity mismatch");
    }

    const history = buildPairBars({
      pool, ohlcvUsd: usd.data.filter((bar) => bar.ts + hour <= ts),
      ohlcvPair: pair?.data.filter((bar) => bar.ts + hour <= ts),
    }, new Map());
    const lastObserved = history.at(-1);
    if (lastObserved && pool.category === "dead" && ts - lastObserved.ts <= 48 * hour) {
      // CoinGecko stops hourly responses at the latest trade for inactive pools even with empty intervals enabled.
      for (let t = lastObserved.ts + hour; t < ts; t += hour) {
        const close = lastObserved.close;
        history.push({ ...lastObserved, ts: t, open: close, high: close, low: close, volumeUsd: 0, synthetic: true });
      }
    }
    const bar = history.at(-1);
    if (!lastObserved || !bar || bar.ts + hour !== ts || !(bar.close > 0) || !(bar.quoteUsd > 0)) {
      throw new Error("CoinGecko did not supply a usable completed hourly bar");
    }
    const poolTvlUsd = meteora.tvlUsd ?? readNumber(meta.data.attributes.reserve_in_usd, "CoinGecko pool TVL");
    const lastRegularClose = equity ? getLastRegularCloseAt(equity.data, ts) : null;
    if (ticker && !lastRegularClose) throw new Error("Yahoo Finance did not supply a completed regular-session price");
    const latestExtended = equity ? getLatestExtendedPrintAt(equity.data, ts) : null;
    const frame: MarketFrame = {
      pool, mode, ts, bar, history, poolTvlUsd, fees: meteora.fees,
      liquidityEvents: liquidity, trades: trades.data,
      equity: ticker && equity ? { ticker, lastRegularClose, latestExtended, ...provenance(equity) } : undefined,
      insights: (notes?.data ?? []).filter((note) => {
        const posted = Date.parse(note.posted_at) / 1000;
        return posted > ts - 86_400 && posted <= ts &&
          [pool.tokenX, pool.tokenY].some(({ symbol }) => note.related_coin_ids.includes(insightCoinIds[symbol]));
      }).map((note) => ({ title: note.title, relatedCoinIds: note.related_coin_ids, postedAt: note.posted_at })),
      sources: {
        ohlcv: provenance(pair ?? usd),
        ohlcvUsd: pair && provenance(usd),
        meteora: meteora.source, trades: provenance(trades), insights: notes && provenance(notes),
      },
    };
    const evidence: EvidenceItem[] = [{
      source: "coingecko", label: "pool_metadata", ts, ...provenance(meta),
      values: { reserveInUsd: readNumber(meta.data.attributes.reserve_in_usd, "CoinGecko pool reserve") },
    }];
    if (bar.ts > lastObserved.ts) {
      evidence.push({
        source: "coingecko", label: "last_observed_hour", ts: lastObserved.ts, ...frame.sources.ohlcv,
        values: { carriedForwardHours: (bar.ts - lastObserved.ts) / hour, pairClose: lastObserved.close },
      });
    }
    if (frame.sources.ohlcvUsd) {
      evidence.push({
        source: "coingecko", label: "ohlcv_hour_usd", ts: bar.ts, ...frame.sources.ohlcvUsd,
        values: { usdClose: bar.usdClose, volumeUsd: bar.volumeUsd, synthetic: bar.synthetic },
      });
    }
    const sourceIssues: string[] = [];
    if (!notes) sourceIssues.push("CoinGecko Coin Insights unavailable");
    if (pool.category !== "dead") {
      try {
        const probeUsd = effective.maxCapitalPerPoolUsd / 2;
        const amount = atomicTokenAmount(probeUsd / bar.usdClose, pool.tokenX.decimals);
        const key = `${pool.tokenX.address}:${pool.tokenY.address}:${amount}:${effective.maxSwapCostBps}`;
        let pending = quoteCache.get(key);
        if (!pending) {
          pending = fetchJupiterQuote({ inputMint: pool.tokenX.address, outputMint: pool.tokenY.address, amount, policy: effective });
          quoteCache.set(key, pending);
        }
        const result = await pending;
        const impact = Number(result.quote.priceImpactPct);
        // A single quote estimates depth only when Jupiter reports positive price impact.
        if (impact > 0) frame.routeDepthUsd = probeUsd / impact;
        evidence.push({
          source: "jupiter", label: "route_quote", ts: Math.floor(Date.parse(result.fetchedAt) / 1000), ...provenance(result),
          values: {
            inAmount: amount.toString(), outAmount: readString(result.quote.outAmount, "Jupiter output amount"),
            priceImpactPct: impact, estimatedCostBps: result.estimatedCostBps, withinPolicy: result.withinPolicy,
            impliedRouteDepthUsd: frame.routeDepthUsd ?? null,
          },
        });
      } catch {
        sourceIssues.push("Jupiter route quote unavailable");
      }
    }
    return {
      frame,
      evidence,
      sourceIssues,
      currentPrice: meteora.currentPrice > 0 ? meteora.currentPrice : bar.close,
    };
  };
}

export type LoadedMarket = Awaited<ReturnType<ReturnType<typeof createLiveMarketReader>>>;

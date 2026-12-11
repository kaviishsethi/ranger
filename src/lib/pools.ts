import type { PoolCategory, PoolDescriptor } from "./types";

const sol = { address: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9 };
const usdc = { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 };
export const cbBtc = { address: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", symbol: "cbBTC", decimals: 8 };
const nvda = { address: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", symbol: "NVDAx", decimals: 8 };
const classic = { dex: "meteora-dlmm" } as const;
const crypto = { ...classic, category: "crypto", assetClass: "crypto" } as const;
const stock = { ...classic, category: "tokenized_stock", assetClass: "tokenized_stock" } as const;
export const solUsd = { tokenX: sol, tokenY: usdc, pairInUsd: true };
const pro = { ...solUsd, dex: "meteora-dlmm-pro", category: "dlmm_pro", assetClass: "crypto" } as const;

export const SOL_USD_REF_POOL = "HTvjzsfX3yU6BUodCjZ5vZkUrAxMDTrBs3CJaq43ashR";

export const TRACKED_POOLS: readonly PoolDescriptor[] = [
  { ...crypto, ...solUsd, address: SOL_USD_REF_POOL, name: "SOL / USDC" },
  {
    ...crypto, ...solUsd,
    address: "BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y",
    name: "SOL / USDC (10bp)",
  },
  {
    ...crypto, address: "Hz1EtXTGaFEtAWRgRNpDMFV6vnSZtQUY9UqmdM6vfKSS", name: "cbBTC / SOL",
    tokenX: cbBtc,
    tokenY: sol, pairInUsd: false,
  },
  {
    ...stock, address: "8Xx3VeN92DsZksHs2nXMiJUcR5JBofqmbXqacoeUTj2g", name: "NVDAx / USDC",
    tokenX: nvda, tokenY: usdc, equityTicker: "NVDA", rwaId: "nvidia", pairInUsd: true,
  },
  {
    ...stock, address: "FCn5zw4gAcfRpQgst5ThFuzBGXbbJ6RocVErgC4vJ9j1", name: "NVDAx / SOL",
    tokenX: nvda, tokenY: sol, equityTicker: "NVDA", rwaId: "nvidia", pairInUsd: false,
  },
  {
    ...stock, address: "CHGfdEfKFYDWGPASCsZnpkDzvpLKNEVoAb4UEorPPkGK", name: "TSLAx / SOL",
    tokenX: { address: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", symbol: "TSLAx", decimals: 8 },
    tokenY: sol, equityTicker: "TSLA", rwaId: "tesla", pairInUsd: false,
  },
  {
    ...stock, address: "DXAbc6Q3BzfnWbJKVdVyEdLfvMprMNtxb8iz36W2ttZj", name: "AMZNx / SOL",
    tokenX: { address: "Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg", symbol: "AMZNx", decimals: 8 },
    tokenY: sol, equityTicker: "AMZN", rwaId: "amazon", pairInUsd: false,
  },
  {
    ...stock, category: "dead", address: "FS86ohSNYHW1B9vQDBVmeN68C5sBmhfCuK1ahE6HZs7", name: "CRCLx / SOL",
    tokenX: { address: "XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1", symbol: "CRCLx", decimals: 8 },
    tokenY: sol, equityTicker: "CRCL", rwaId: "circle-internet-group", pairInUsd: false, note: "Drained xStock pool",
  },
  {
    ...classic, category: "dead", assetClass: "crypto",
    address: "798PWsQs1CHpV61rq8J19MdGWztXYDoB8XfgQgWcHaRY", name: "MELANIA / TRUMP",
    tokenX: { address: "FUAfBo2jgks6gB4Z4LfZkqSZgzNucisEHqnNebaRxM1P", symbol: "MELANIA", decimals: 6 },
    tokenY: { address: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", symbol: "TRUMP", decimals: 6 },
    pairInUsd: false, note: "Collapsed meme DLMM pool",
  },
  { ...pro, address: "FWzg1EHRPniBpHsNvWdZuatCUkEr5ErwHovdMni4qMaS", name: "SOL / USDC (DLMM Pro #1)" },
  { ...pro, address: "54AtPn5pACV1b8Wb6B7ebkwV8A4RQS5Gos4ci6g9qD12", name: "SOL / USDC (DLMM Pro #2)" },
];

export function getPoolByAddress(address: string): PoolDescriptor | undefined {
  return TRACKED_POOLS.find((pool) => pool.address === address);
}

export function getPoolsByCategory(category: PoolCategory): readonly PoolDescriptor[] {
  return TRACKED_POOLS.filter((pool) => pool.category === category);
}

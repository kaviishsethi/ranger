export interface Mandate {
  mint: string;
  amount: number; // original token units
  mandate: "preserve" | "yield";
  stopLossPct: number; // 0 < pct < 100, measured against starting USD value
}

export interface PortfolioCandidate {
  poolAddress: string;
  poolName: string;
  score: number | null;
  tvlUsd?: number | null;
  lpFeeRate?: number | null;
  risks?: string[];
  tier: "recommended" | "watchlist" | "avoid" | "unverified";
  action: "idle" | "open" | "hold" | "withdraw";
  reason: string;
  allocatedAmount: number; // proposed allocation in base token equivalents
  currentUsd: number; // observed LP value
  source: string;
  // Set when Ranger can take a deposit here: a classic DLMM pool pairing two crypto majors.
  manageable?: { tokenX: string; tokenY: string };
}

export interface Portfolio extends Mandate {
  id: string;
  symbol: string;
  watchOnly?: boolean;
  startedAt: string;
  checkedAt: string;
  mode: "wallet" | "model";
  source: "live" | "snapshot" | "unavailable";
  asOf: string; // last successful market mark
  status: "idle" | "allocated" | "paused" | "stopped";
  reason: string;
  startUsd: number;
  priceUsd: number;
  valueUsd: number;
  holdUsd: number;
  stopUsd: number;
  stoppedAt: string | null;
  idleAmount: number; // remaining base tokens after proposal
  candidates: PortfolioCandidate[];
  research: {
    poolName: string;
    mode: "ai" | "offline";
    verdict: "approved" | "rejected" | "insufficient_sample" | "abstained";
    reason: string;
    testDeltaVsHoldUsd: number | null;
    history?: {
      sha256: string; fetchedAt: string; reference: string | null; fallback: string | null; model: string | null;
      designs: string[]; selected: string | null; trainingHours: number | null; testHours: number | null;
      test: { strategy: number; hold: number; baseline: number; staticRange: number } | null;
    };
  } | null;
}

export interface PortfolioView {
  assets: { symbol: string; mint: string; decimals: number }[];
  owner: string | null; // plan wallet or configured default before a plan starts
  configuredOwner: string | null;
  livePrices: boolean;
  ownerTokenRequired: boolean;
  checkIntervalMs: number;
  aiConfigured: boolean;
  portfolio: Portfolio | null;
}

export type PortfolioRequest = ({ action: "start"; wallet?: string | null } & Mandate) | { action: "check" | "research" | "reset"; id: string };

export const deployableShare = (mode: Mandate["mandate"]) => mode === "preserve" ? 0.1 : 1;

export interface ListedAsset {
  id: string;
  mint: string;
  symbol: string;
  name: string;
}

export interface AssetDirectory {
  assets: ListedAsset[];
  fetchedAt: string;
  source: "live" | "saved";
}

export type Holding = ListedAsset & { decimals: number; precisionLimited: boolean; displayAmount?: number };

export interface WalletInventory {
  balances: Record<string, number>;
  holdings: Holding[];
  source: AssetDirectory["source"];
  fetchedAt: string;
}

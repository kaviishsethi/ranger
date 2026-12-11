import { BRAND } from "../lib/brand";
import { getUsMarketSession, isWeekendGapWindow } from "../lib/market-hours";
import type {
  AgentAction, AgentActionKind, AgentReceipt, EvidenceItem, MarketFrame, MarketSessionState, PolicyConfig,
} from "../lib/types";
import {
  type ClPosition, type SwapVenue, type TokenAmounts, estimateBarFeeUsd, fullExitCostBps, halfWidthPctOf, impermanentLossUsd, isInRange,
  openPosition, positionAmounts, positionValueUsd, repositionCost, swapDepthUsd, valueUsd,
} from "./lp-math";
import { DEFAULT_MAX_EXIT_COST_BPS, resolveEffectivePolicy, validateLiveEligibility } from "./policy";
import { equityParkReason } from "./equity-strategy";
import { confirmedBreak, rangeWidths, recovered } from "./strategy";
import { type DangerKind, type DangerSignal, type SignalReport, evaluateSignals, sig } from "./signals";
import { type BinRange, type RangeTarget, binIdToPrice, priceToBinId, closedHoursWidenFactor, snapRangeToBins, targetHalfWidthPct } from "./volatility";

/** Recenter only once price is more than this fraction beyond either range edge; never while inside the range. */
export const EXIT_HYSTERESIS_PCT = 0.005;
/** Pre-close widening runs only when the current half-width is below this share of the closed-hours target. */
export const WIDEN_TRIGGER_RATIO = 0.75;
/** Post-open narrowing runs only when the current half-width exceeds this multiple of the regular-hours target. */
export const NARROW_TRIGGER_RATIO = 2.2;
/** After a danger exit, re-entry needs trailing 24h volume of at least this multiple of `minDailyVolumeUsd`. */
export const RECOVERY_VOLUME_MULTIPLE = 1.5;
/** A skip_policy receipt with the same code repeats at most weekly (and never more than once per cooldown). */
export const SKIP_REPEAT_SEC = 7 * 86_400;
/** Price-dislocation signals withdraw to idle tokens instead of selling at a dislocated price. */
const WITHDRAW_ONLY_DANGERS: ReadonlySet<DangerKind> = new Set(["closed_spread", "source_disagreement"]);

export type AgentStatus = "idle" | "active" | "parked" | "exited" | "blocked";

export interface ManagedPosition extends ClPosition {
  lowerBinId: number;
  upperBinId: number;
  openedAt: number;
  // True while the range carries the closed-hours widening for a stock pool.
  widened: boolean;
}

export interface AgentLedger {
  feesUsd: number;
  swapCostsUsd: number;
  realizedIlUsd: number;
  barsTotal: number;
  barsDeployed: number;
  barsInRange: number;
  actions: Partial<Record<AgentActionKind, number>>;
}

export interface AgentState {
  poolAddress: string;
  status: AgentStatus;
  position: ManagedPosition | null;
  // Withdrawn but unswapped tokens (weekend parks and dislocation exits).
  idle: TokenAmounts | null;
  // Inventory outside the deployment cap, tracked at mark but excluded from trades.
  reserve?: TokenAmounts;
  cashUsd: number;
  statusSince: number | null;
  lastRebalanceAt: number | null;
  lastSkip: { code: string; ts: number } | null;
  ledger: AgentLedger;
}

export interface StepMarks {
  feeUsd: number;
  // Position value the bar's fee was attributed against (0 when undeployed).
  feeCapitalUsd: number;
  inRange: boolean;
  deployed: boolean;
  preActionEquityUsd: number;
  equityUsd: number;
}

export interface StepResult {
  nextState: AgentState;
  action: AgentAction;
  receipt: AgentReceipt | null;
  signals: SignalReport;
  marks: StepMarks;
  // Position held before the action, for post-hoc audits.
  previousPosition: ManagedPosition | null;
}

export type StockRule = "open" | "settling" | "pre_close" | "park" | "closed_weekday";

/**
 * Starts undeployed with either USDC (`capitalUsd`) or, when `initialTokens` is given, that token endowment and no
 * cash, so the first open swaps only the difference between the endowment and the range's mix.
 */
export function createAgentState(poolAddress: string, capitalUsd: number, initialTokens?: TokenAmounts | null): AgentState {
  return {
    poolAddress, status: "idle", position: null, idle: initialTokens ? { ...initialTokens } : null,
    cashUsd: initialTokens ? 0 : capitalUsd, statusSince: null, lastRebalanceAt: null, lastSkip: null,
    ledger: {
      feesUsd: 0, swapCostsUsd: 0, realizedIlUsd: 0,
      barsTotal: 0, barsDeployed: 0, barsInRange: 0, actions: {},
    },
  };
}

export function agentEquityUsd(state: AgentState, price: number, quoteUsd: number): number {
  return (state.position ? positionValueUsd(state.position, price, quoteUsd) : 0) +
    (state.idle ? valueUsd(state.idle, price, quoteUsd) : 0) +
    (state.reserve ? valueUsd(state.reserve, price, quoteUsd) : 0) + state.cashUsd + state.ledger.feesUsd;
}

/** Where a tokenized-stock pool stands against the NYSE/Nasdaq session at a decision time. */
export function stockMarketRule(tsMs: number, policy: PolicyConfig): {
  rule: StockRule; session: MarketSessionState; closeMs: number | null;
} {
  const session = getUsMarketSession(tsMs);
  if (isWeekendGapWindow(tsMs)) return { rule: "park", session, closeMs: null };
  if (!session.isOpen) return { rule: "closed_weekday", session, closeMs: null };
  const closeMs = Date.parse(session.nextCloseIso);
  if ((session.minutesUntilClose ?? Infinity) <= policy.preCloseParkMinutes) {
    return { rule: isWeekendGapWindow(closeMs) ? "park" : "pre_close", session, closeMs };
  }
  if ((session.minutesSinceOpen ?? 0) < policy.reopenSettleMinutes) return { rule: "settling", session, closeMs };
  return { rule: "open", session, closeMs };
}

const money = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2 })}`;
const price = (value: number) => Number(value.toPrecision(6)).toString();
const etTimeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit",
});
const etTime = (iso: string) => etTimeFormat.format(Date.parse(iso)) + " ET";

function cloneState(state: AgentState): AgentState {
  return {
    ...state,
    position: state.position ? { ...state.position } : null,
    idle: state.idle ? { ...state.idle } : null,
    lastSkip: state.lastSkip ? { ...state.lastSkip } : null,
    ledger: { ...state.ledger, actions: { ...state.ledger.actions } },
  };
}

interface Decision {
  kind: AgentActionKind;
  code: string;
  reason: string;
  capitalUsd?: number;
  range?: BinRange;
  target?: RangeTarget;
  swapCostUsd?: number;
  swapCostBps?: number;
}

export interface PortfolioRisk {
  preserve: boolean;
  stopUsd: number;
  // The live coordinator marks the entire wallet once, outside any individual pool.
  portfolioUsd?: number;
  stopped?: boolean;
}

interface Context {
  risk?: PortfolioRisk;
  s: AgentState;
  frame: MarketFrame;
  policy: PolicyConfig;
  signals: SignalReport;
  venue: SwapVenue;
  P: number;
  q: number;
}

interface Plan {
  from: TokenAmounts;
  inventoryUsd: number;
  cashUsed: number;
  reserve?: TokenAmounts;
  target: RangeTarget;
  range: BinRange;
  costUsd: number;
  costBps: number;
}

const ZERO: TokenAmounts = { x: 0, y: 0 };

/** Plans a position over the current inventory (live position, else idle tokens plus cash up to the cap). */
function plan(ctx: Context, closedFactor: number): Plan | null {
  const { s, frame, policy, P, q, venue } = ctx;
  let from: TokenAmounts;
  let cashUsed = 0;
  let reserve: TokenAmounts | undefined;
  if (s.position) {
    from = positionAmounts(s.position, P);
  } else {
    from = s.idle ?? ZERO;
    const idleUsd = valueUsd(from, P, q);
    if (s.reserve && idleUsd - policy.maxCapitalPerPoolUsd > 1e-8) {
      const share = policy.maxCapitalPerPoolUsd / idleUsd;
      reserve = { x: from.x * (1 - share), y: from.y * (1 - share) };
      from = { x: from.x * share, y: from.y * share };
    }
    cashUsed = Math.max(0, Math.min(s.cashUsd, policy.maxCapitalPerPoolUsd - valueUsd(from, P, q)));
  }
  const inventoryUsd = valueUsd(from, P, q) + cashUsed;
  if (!(inventoryUsd > 1)) return null;
  const target = targetHalfWidthPct({
    bars: frame.history, policy, poolTvlUsd: frame.poolTvlUsd, capitalUsd: inventoryUsd, closedFactor,
  });
  const { tickSpacing, binStep } = frame.fees;
  const { decimals: xDecimals } = frame.pool.tokenX;
  const { decimals: yDecimals } = frame.pool.tokenY;
  // Keep the stock session widening symmetric, regardless of directional views.
  const widths = rangeWidths(frame, closedFactor > 1 ? "centered" : policy.blueprint?.range ?? "centered",
    target.halfWidthPct, policy.minHalfWidthPct, policy.maxHalfWidthPct);
  const range = snapRangeToBins(P, widths.down, binStep, xDecimals, yDecimals, widths.up);
  if (ctx.risk?.preserve) {
    // A base-only DLMM position must start above the active price.
    const spacing = tickSpacing ?? 1;
    range.lowerBinId = (Math.floor(priceToBinId(P, binStep, xDecimals, yDecimals) / spacing) + 1) * spacing;
    range.upperBinId = Math.max(range.lowerBinId + spacing, range.upperBinId);
    range.lowerPrice = binIdToPrice(range.lowerBinId, binStep, xDecimals, yDecimals);
    range.upperPrice = binIdToPrice(range.upperBinId, binStep, xDecimals, yDecimals);
    range.binCount = (range.upperBinId - range.lowerBinId) / spacing + 1;
  }
  if (tickSpacing) {
    range.lowerBinId = Math.floor(range.lowerBinId / tickSpacing) * tickSpacing;
    range.upperBinId = Math.ceil(range.upperBinId / tickSpacing) * tickSpacing;
    range.lowerPrice = binIdToPrice(range.lowerBinId, binStep, xDecimals, yDecimals);
    range.upperPrice = binIdToPrice(range.upperBinId, binStep, xDecimals, yDecimals);
    range.binCount = (range.upperBinId - range.lowerBinId) / tickSpacing + 1;
  }
  const draft = positionAmounts(openPosition(inventoryUsd, P, range.lowerPrice, range.upperPrice, q), P);
  const costUsd = ctx.risk?.preserve && from.y === 0 ? 0 : repositionCost(from, draft, P, q, venue).costUsd;
  return { from, inventoryUsd, cashUsed, reserve, target, range, costUsd, costBps: 10_000 * costUsd / inventoryUsd };
}

function applyPlan(ctx: Context, p: Plan, widened: boolean) {
  const { s, frame, P, q } = ctx;
  if (s.position) s.ledger.realizedIlUsd += impermanentLossUsd(s.position, P, q);
  const position = openPosition(p.inventoryUsd - p.costUsd, P, p.range.lowerPrice, p.range.upperPrice, q);
  s.position = { ...position, lowerBinId: p.range.lowerBinId, upperBinId: p.range.upperBinId, openedAt: frame.ts, widened };
  s.idle = null;
  if (p.reserve) s.reserve = { x: (s.reserve?.x ?? 0) + p.reserve.x, y: (s.reserve?.y ?? 0) + p.reserve.y };
  s.cashUsd -= p.cashUsed;
  s.ledger.swapCostsUsd += p.costUsd;
  s.lastRebalanceAt = frame.ts;
  s.lastSkip = null;
}

/** Pulls the position (and any idle tokens) out; optionally sells everything to USDC. */
function managedTokens({ s, P }: Context) {
  let tokens = s.idle ?? ZERO;
  if (s.position) {
    const amounts = positionAmounts(s.position, P);
    tokens = { x: tokens.x + amounts.x, y: tokens.y + amounts.y };
  }
  return tokens;
}

function withdraw(ctx: Context, toUsdc: boolean) {
  const { s, P, q, venue } = ctx;
  const tokens = managedTokens(ctx);
  if (s.position) {
    s.ledger.realizedIlUsd += impermanentLossUsd(s.position, P, q);
    s.position = null;
  }
  const value = valueUsd(tokens, P, q);
  let costUsd = 0;
  if (toUsdc) {
    costUsd = repositionCost(tokens, ZERO, P, q, venue).costUsd;
    s.cashUsd += value - costUsd;
    s.ledger.swapCostsUsd += costUsd;
    s.idle = null;
  } else {
    s.idle = value > 0 ? tokens : null;
  }
  return { valueUsd: value, costUsd };
}

function skip(ctx: Context, code: string, reason: string): Decision {
  const { s, frame, policy } = ctx;
  const repeat = Math.max(SKIP_REPEAT_SEC, policy.minRebalanceIntervalSec);
  if (s.lastSkip && s.lastSkip.code === code && frame.ts - s.lastSkip.ts < repeat) {
    return { kind: "hold", code: "throttled_skip", reason: "" };
  }
  s.lastSkip = { code, ts: frame.ts };
  return { kind: "skip_policy", code, reason };
}

const hold = (): Decision => ({ kind: "hold", code: "hold", reason: "" });

function rangeText(p: Plan, P: number, frame: MarketFrame, policy: PolicyConfig) {
  const vol = p.target.fallback ? "baseline band, <12h history" : `σ1h ${(p.target.volatility.hourly * 100).toFixed(2)}%`;
  const band = policy.blueprint
    ? `−${((1 - p.range.lowerPrice / P) * 100).toFixed(1)}% / +${((p.range.upperPrice / P - 1) * 100).toFixed(1)}%`
    : `±${p.target.halfWidthPct.toFixed(1)}%`;
  return `bins ${p.range.lowerBinId}–${p.range.upperBinId} (${band}, ${vol}) at ` +
    `${price(P)} ${frame.pool.tokenY.symbol}/${frame.pool.tokenX.symbol}`;
}

function planned(kind: AgentActionKind, code: string, p: Plan, reason: string, capitalUsd: number): Decision {
  return { kind, code, reason, capitalUsd, range: p.range, target: p.target, swapCostUsd: p.costUsd, swapCostBps: p.costBps };
}

/** Opens from idle tokens and cash, subject to the swap-cost cap like every discretionary swap. */
function enter(ctx: Context, kind: "open" | "reenter_open", closedFactor: number, lead: string): Decision {
  const { s, frame, policy, P } = ctx;
  if (policy.blueprint?.entry === "recovery" && !recovered(frame)) {
    return skip(ctx, "await_recovery", "Entry waits for three consecutive traded hourly closes with two price increases.");
  }
  if (ctx.risk?.preserve && s.idle?.y) return skip(ctx, "quote_inventory", "Keep converted tokens idle without swapping.");
  const p = plan(ctx, closedFactor);
  const blocked = kind === "open" ? "entry_blocked" : "reentry_blocked";
  if (!p) return skip(ctx, blocked, "No deployable capital.");
  if (p.costBps > policy.maxSwapCostBps) {
    return skip(ctx, blocked,
      `${lead} blocked: entry swaps would cost ${p.costBps.toFixed(1)} bps of ${money(p.inventoryUsd)} (cap ${policy.maxSwapCostBps} bps).`);
  }
  if (policy.enforceExitCapacity) {
    const { q, venue } = ctx;
    const position = openPosition(p.inventoryUsd - p.costUsd, P, p.range.lowerPrice, p.range.upperPrice, q);
    const costBps = fullExitCostBps(positionAmounts(position, P), P, q, venue);
    const limit = policy.maxExitCostBps ?? DEFAULT_MAX_EXIT_COST_BPS;
    if (costBps > limit) {
      return skip(ctx, "exit_capacity", `${lead} blocked: full exit would cost ${costBps.toFixed(1)} bps (cap ${limit} bps).`);
    }
  }
  applyPlan(ctx, p, closedFactor > 1);
  s.status = "active";
  s.statusSince = frame.ts;
  return planned(kind, kind, p,
    `${lead}: ${money(p.inventoryUsd - p.costUsd)} across ${rangeText(p, P, frame, policy)}; swap cost ${money(p.costUsd)} (${p.costBps.toFixed(1)} bps).`,
    p.inventoryUsd - p.costUsd);
}

function dangerExitPlan(ctx: Context, exits: DangerSignal[]) {
  if (ctx.risk) return { toUsdc: false, explanation: "portfolio withdrawal retains both tokens" };
  const sellSignals = exits.filter(({ kind }) => !WITHDRAW_ONLY_DANGERS.has(kind));
  if (ctx.policy.droughtExitMode === "exit_cost_aware" && sellSignals.length > 0 &&
      sellSignals.every(({ kind }) => kind === "volume_drought")) {
    const { P, q, venue } = ctx;
    const cost = fullExitCostBps(managedTokens(ctx), P, q, venue);
    const limit = ctx.policy.maxExitCostBps ?? DEFAULT_MAX_EXIT_COST_BPS;
    return { toUsdc: cost > limit, explanation: `full exit ${cost.toFixed(1)} bps vs ${limit} bps limit` };
  }
  return { toUsdc: sellSignals.length > 0 };
}

function exitDanger(ctx: Context, exits: DangerSignal[], plan = dangerExitPlan(ctx, exits)): Decision {
  const { s, frame } = ctx;
  const { toUsdc, explanation } = plan;
  const hadPosition = s.position !== null;
  const { valueUsd: value, costUsd } = withdraw(ctx, toUsdc);
  s.status = "exited";
  s.statusSince = frame.ts;
  const what = hadPosition ? `Exited ${money(value)}` : `Sold ${money(value)} of idle tokens`;
  const where = toUsdc ? `to USDC (swap cost ${money(costUsd)})`
    : explanation ? "to idle tokens, no swap" : "to idle tokens, no swap at a dislocated price";
  return {
    kind: "exit_danger", code: exits[0].kind, capitalUsd: value - costUsd, swapCostUsd: costUsd,
    reason: `${what} ${where}${explanation ? ` (${explanation})` : ""}: ${exits.map((d) => d.message).join(" ")}`,
  };
}

function decideActive(ctx: Context, rule: StockRule | null, closedFactor: number, exits: DangerSignal[]): Decision {
  const { s, frame, policy, P } = ctx;
  const position = s.position as ManagedPosition;
  if (exits.length > 0) return exitDanger(ctx, exits);
  if (rule === "park") {
    const { valueUsd: value } = withdraw(ctx, false);
    s.status = "parked";
    s.statusSince = frame.ts;
    const session = getUsMarketSession(frame.ts * 1000);
    return {
      kind: "park_weekend", code: "weekend_gap", capitalUsd: value, swapCostUsd: 0,
      reason: `Withdrew ${money(value)} to idle tokens for the weekend gap (${session.etLabel}); ` +
        `re-entry after ${etTime(session.nextOpenIso)} + ${policy.reopenSettleMinutes} min.`,
    };
  }
  if (rule && policy.blueprint?.equitySession) {
    const reason = equityParkReason(frame, policy, rule);
    if (reason) {
      const { valueUsd: value } = withdraw(ctx, false);
      s.status = "parked";
      s.statusSince = frame.ts;
      return { kind: "park_session", code: policy.blueprint.equitySession, capitalUsd: value, swapCostUsd: 0,
        reason: `Withdrew ${money(value)} to idle tokens. ${reason} Re-entry requires a fresh regular-session price.` };
    }
    if (rule === "closed_weekday") return hold();
  }
  // Never swap mixed inventory back into a single-sided band.
  if (ctx.risk?.preserve && positionAmounts(position, P).y > 0) return hold();
  const currentHalfWidth = halfWidthPctOf(position.lowerPrice, position.upperPrice);
  if (rule === "pre_close" && !position.widened) {
    const p = plan(ctx, closedFactor) as Plan;
    // Already wide enough for the night: keep it and skip the round-trip swap.
    if (currentHalfWidth >= WIDEN_TRIGGER_RATIO * p.target.halfWidthPct) {
      position.widened = true;
      return hold();
    }
    if (p.costBps > policy.maxSwapCostBps) {
      return skip(ctx, "widen_swap_cost",
        `Widening before the close would cost ${p.costBps.toFixed(1)} bps (cap ${policy.maxSwapCostBps} bps); keeping the range.`);
    }
    applyPlan(ctx, p, true);
    return planned("widen_pre_close", "pre_close", p,
      `Widened to ±${p.target.halfWidthPct.toFixed(1)}% before the ${frame.equity?.ticker ?? "reference"} close ` +
      `for ${money(p.costUsd)} (${p.costBps.toFixed(1)} bps).`, p.inventoryUsd - p.costUsd);
  }

  const lower = position.lowerPrice * (1 - EXIT_HYSTERESIS_PCT);
  const upper = position.upperPrice * (1 + EXIT_HYSTERESIS_PCT);
  const outside = P < lower || P > upper;
  if (outside && policy.blueprint?.recenter === "anchor") {
    return skip(ctx, "anchored_range", "Keeping the original band outside the range. Price moves alone cannot trigger a swap.");
  }
  if (outside && policy.blueprint?.recenter === "confirmed" && !confirmedBreak(frame, s.lastRebalanceAt, lower, upper)) {
    return skip(ctx, "await_confirmation", "Waiting for two consecutive traded hourly closes beyond the same range edge.");
  }
  const narrow = !outside && position.widened && rule === "open" &&
    currentHalfWidth > NARROW_TRIGGER_RATIO * (plan(ctx, closedFactor) as Plan).target.halfWidthPct;
  if (!outside && !narrow) {
    s.lastSkip = null;
    return hold();
  }
  const why = outside
    ? `Price ${price(P)} left [${price(position.lowerPrice)}, ${price(position.upperPrice)}] by more than ${EXIT_HYSTERESIS_PCT * 100}%`
    : `Market reopened; narrowing the ±${currentHalfWidth.toFixed(1)}% closed-hours range`;
  const sinceRebalance = s.lastRebalanceAt === null ? Infinity : frame.ts - s.lastRebalanceAt;
  if (sinceRebalance < policy.minRebalanceIntervalSec) {
    return skip(ctx, "cooldown",
      `${why}, but the last rebalance was ${(sinceRebalance / 3600).toFixed(1)}h ago (cooldown ${policy.minRebalanceIntervalSec / 3600}h).`);
  }
  const p = plan(ctx, closedFactor) as Plan;
  if (p.costBps > policy.maxSwapCostBps) {
    return skip(ctx, "swap_cost", `${why}, but recentering would cost ${p.costBps.toFixed(1)} bps (cap ${policy.maxSwapCostBps} bps).`);
  }
  applyPlan(ctx, p, closedFactor > 1);
  return planned("recenter", outside ? "out_of_range" : "reopen_narrow", p,
    `${why}; recentered to ${rangeText(p, P, frame, policy)} for ${money(p.costUsd)} (${p.costBps.toFixed(1)} bps).`,
    p.inventoryUsd - p.costUsd);
}

function decide(ctx: Context): Decision {
  const { s, frame, policy, signals } = ctx;
  const { pool } = frame;
  const tsMs = frame.ts * 1000;

  if (ctx.risk && (ctx.risk.stopped || s.status === "blocked" ||
      (ctx.risk.portfolioUsd ?? agentEquityUsd(s, ctx.P, ctx.q)) <= ctx.risk.stopUsd)) {
    const blocked = s.status === "blocked";
    s.status = "blocked";
    if (blocked && !s.position) return hold();
    const capitalUsd = s.position ? withdraw(ctx, false).valueUsd : 0;
    return { kind: capitalUsd ? "close" : "skip_policy", code: "stop_loss", capitalUsd,
      reason: "Portfolio stop reached. Withdraw liquidity to idle tokens and block re-entry." };
  }
  const eligibility = validateLiveEligibility(pool, frame.mode, policy);
  if (!eligibility.allowed) {
    s.status = "blocked";
    if (s.position) {
      const { valueUsd: value, costUsd } = withdraw(ctx, false);
      return { kind: "close", code: eligibility.code, reason: `Closed ${money(value)}: ${eligibility.reason}`, capitalUsd: value, swapCostUsd: costUsd };
    }
    return skip(ctx, eligibility.code, eligibility.reason);
  }
  if (s.status === "blocked") s.status = "idle";

  const isStock = pool.assetClass === "tokenized_stock";
  const market = isStock ? stockMarketRule(tsMs, policy) : null;
  const rule = market?.rule ?? null;
  let closedFactor = 1;
  if (market && rule === "closed_weekday") closedFactor = closedHoursWidenFactor(market.session, tsMs, false);
  if (market?.closeMs && rule === "pre_close") {
    closedFactor = closedHoursWidenFactor(getUsMarketSession(market.closeMs), market.closeMs, false);
  }
  const exits = signals.dangers.filter((d) => d.severity === "exit");
  const stockEntryAllowed = !isStock || rule === "open" || rule === "closed_weekday";

  if (s.status === "active") return decideActive(ctx, rule, closedFactor, exits);
  // Idle tokens left after a park or dislocation exit are sold if a collapse-type signal appears.
  if (s.idle) {
    const exit = dangerExitPlan(ctx, exits);
    if (exit.toUsdc) return exitDanger(ctx, exits, exit);
  }
  if (rule && policy.blueprint?.equitySession) {
    if (rule !== "open") return hold();
    const reason = equityParkReason(frame, policy, rule);
    if (reason) return skip(ctx, "equity_entry_blocked", reason);
  }
  if (s.status === "parked") {
    if (rule !== "open") return hold();
    if (exits.length > 0) return skip(ctx, "reentry_blocked", `Re-entry held after the open: ${exits[0].message}`);
    return enter(ctx, "reenter_open", 1, `Market open ${policy.reopenSettleMinutes}+ min; re-entered`);
  }
  if (s.status === "exited") {
    const volume = signals.metadata.trailing24hVolumeUsd;
    const recovered = exits.length === 0 && volume !== null &&
      volume >= RECOVERY_VOLUME_MULTIPLE * policy.minDailyVolumeUsd &&
      frame.ts - (s.statusSince ?? 0) >= policy.minRebalanceIntervalSec;
    if (!recovered || !stockEntryAllowed) return hold();
    return enter(ctx, "open", closedFactor, `Recovered (24h volume ${money(volume)}, no danger signals); re-entered`);
  }
  if (!stockEntryAllowed) return hold();
  if (exits.length > 0) return skip(ctx, "entry_blocked", `Entry held: ${exits[0].message}`);
  return enter(ctx, "open", closedFactor, "Opened");
}

function toAction(d: Decision): AgentAction {
  switch (d.kind) {
    case "open": case "recenter": case "widen_pre_close": case "reenter_open": {
      const range = d.range as BinRange;
      return {
        kind: d.kind, lowerBinId: range.lowerBinId, upperBinId: range.upperBinId,
        lowerPrice: sig(range.lowerPrice), upperPrice: sig(range.upperPrice), capitalUsd: sig(d.capitalUsd ?? 0, 8),
      };
    }
    case "park_weekend": case "park_session": case "exit_danger": case "close":
      return { kind: d.kind, capitalUsd: sig(d.capitalUsd ?? 0, 8) };
    default:
      return { kind: d.kind === "skip_policy" ? "skip_policy" : "hold" };
  }
}

export function memoPreview(poolAddress: string, ts: number, action: AgentAction, code: string): string {
  const range = "lowerBinId" in action ? `${action.lowerBinId}:${action.upperBinId}` : "-";
  return [BRAND.memoPrefix, "v1", poolAddress.slice(0, 8), action.kind, ts, range, code].join("|");
}

function decisionEvidence(ctx: Context, d: Decision): EvidenceItem {
  const { frame, s, venue } = ctx;
  const values: EvidenceItem["values"] = {
    binStep: frame.fees.binStep, swapFeeRate: sig(frame.fees.swapFeeRate), lpFeeRate: sig(frame.fees.lpFeeRate),
    poolTvlUsd: sig(frame.poolTvlUsd), swapDepthUsd: sig(venue.depthUsd), feeSource: frame.fees.detail,
  };
  if (ctx.policy.blueprint) {
    const { entry, range, recenter } = ctx.policy.blueprint;
    Object.assign(values, { entryRule: entry, rangeRule: range, recenterRule: recenter });
    if (ctx.policy.blueprint.equitySession) {
      values.equitySession = ctx.policy.blueprint.equitySession;
      values.quoteUsd = sig(frame.bar.quoteUsd);
      values.extendedPrintTs = frame.equity?.latestExtended?.ts ?? null;
    }
  }
  if (frame.fees.tickSpacing) values.tickSpacing = frame.fees.tickSpacing;
  if (d.range && d.target) {
    Object.assign(values, {
      lowerBinId: d.range.lowerBinId, upperBinId: d.range.upperBinId,
      lowerPrice: sig(d.range.lowerPrice), upperPrice: sig(d.range.upperPrice),
      halfWidthPct: sig(ctx.policy.blueprint ? halfWidthPctOf(d.range.lowerPrice, d.range.upperPrice) : d.target.halfWidthPct, 4),
      sigmaHourlyPct: sig(d.target.volatility.hourly * 100, 4),
      volSamples: d.target.volatility.samples, densityFactor: sig(d.target.densityFactor, 4),
      closedHoursFactor: sig(d.target.closedFactor, 4),
    });
  } else if (s.position) {
    Object.assign(values, { lowerPrice: sig(s.position.lowerPrice), upperPrice: sig(s.position.upperPrice) });
  }
  if (d.swapCostUsd !== undefined) values.swapCostUsd = sig(d.swapCostUsd);
  if (d.swapCostBps !== undefined) values.swapCostBps = sig(d.swapCostBps, 4);
  return {
    source: "meteora", label: "pool_config_and_plan", endpoint: frame.sources.meteora.endpoint,
    fetchedAt: frame.sources.meteora.fetchedAt, ts: frame.ts, values,
  };
}

/**
 * One decision step, shared by replay and live: accrue the completed bar, read signals,
 * then open, hold, recenter, widen, park, re-enter, exit or skip under the owner's policy.
 */
export function evaluatePositionStep(state: AgentState, frame: MarketFrame, policy: PolicyConfig, risk?: PortfolioRisk): StepResult {
  const effective = resolveEffectivePolicy(policy, frame.pool.address);
  const s = cloneState(state);
  if (effective.maxCapitalPerPoolUsd < policy.maxCapitalPerPoolUsd) s.reserve ??= ZERO;
  policy = effective;
  const previousPosition = state.position ? { ...state.position } : null;
  const { bar, pool } = frame;
  const P = bar.close;
  const q = bar.quoteUsd;
  const signals = evaluateSignals(frame, policy);
  const venue: SwapVenue = {
    swapFeeRate: frame.fees.swapFeeRate, quoteConversionRate: frame.fees.quoteConversionRate,
    depthUsd: swapDepthUsd(frame.poolTvlUsd, signals.metadata.trailing24hVolumeUsd ?? 0, frame.routeDepthUsd),
  };

  s.ledger.barsTotal++;
  let feeUsd = 0;
  let feeCapitalUsd = 0;
  let inRange = false;
  if (s.position) {
    feeCapitalUsd = positionValueUsd(s.position, P, q);
    const fee = estimateBarFeeUsd({
      low: bar.low, high: bar.high, volumeUsd: bar.volumeUsd, lowerPrice: s.position.lowerPrice,
      upperPrice: s.position.upperPrice, capitalUsd: feeCapitalUsd, lpFeeRate: frame.fees.lpFeeRate,
      poolTvlUsd: frame.poolTvlUsd, deadPool: pool.category === "dead",
    });
    feeUsd = fee.feeUsd;
    inRange = isInRange(s.position, P);
    s.ledger.feesUsd += fee.feeUsd;
    s.ledger.barsDeployed++;
    if (inRange) s.ledger.barsInRange++;
  }
  const preActionEquityUsd = agentEquityUsd(s, P, q);
  const ctx: Context = { s, frame, policy, signals, venue, P, q, risk };
  const decision = decide(ctx);
  const action = toAction(decision);
  const equityUsd = agentEquityUsd(s, P, q);
  s.ledger.actions[action.kind] = (s.ledger.actions[action.kind] ?? 0) + 1;

  const receipt: AgentReceipt | null = action.kind === "hold" ? null : {
    id: `${pool.address.slice(0, 8)}-${frame.ts}-${action.kind}`,
    poolAddress: pool.address,
    ts: frame.ts,
    action,
    reason: decision.reason,
    evidence: [decisionEvidence(ctx, decision), ...signals.evidence],
    memo: memoPreview(pool.address, frame.ts, action, decision.code),
    equityUsd: sig(equityUsd, 8),
  };
  return {
    nextState: s, action, receipt, signals, previousPosition,
    marks: { feeUsd, feeCapitalUsd, inRange, deployed: s.position !== null, preActionEquityUsd, equityUsd },
  };
}

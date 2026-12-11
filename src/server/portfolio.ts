import { randomUUID } from "node:crypto";
import { createAgentState, evaluatePositionStep } from "../engine/agent";
import { allocate, assets, stopCandidates, stopReached, validAmount } from "../engine/portfolio";
import { validatePoolOverrides } from "../engine/policy";
import type { Holding, Mandate, Portfolio, PortfolioRequest, PortfolioView } from "../lib/portfolio";
import { getPoolByAddress } from "../lib/pools";
import type { PolicyConfig } from "../lib/types";
import { loadSnapshot } from "../replay/runner";
import { canonicalSha256, evaluateTrainingOnly, ownerPolicyForVerification, verifyStrategyProposal } from "../replay/verifier";
import { getProposalOwner } from "../solana/privy";
import { buildUnsignedDlmmCloseTx } from "../solana/meteora-dlmm";
import { buildUnsignedProposal } from "./agent-proposal";
import { markOnchainPosition, proposalConfig } from "./agent-runner";
import { createLiveMarketReader } from "./live-market";
import { DEFAULT_SNAPSHOT_DIR } from "./pool-screener";
import { discover, inventory, simulationAsset, walletHoldings, walletKey, type Balances, type Discovery, type Inventory } from "./portfolio-market";
import { RuntimeConflictError, RuntimeInputError, runtimeStore, type RuntimeProposal } from "./runtime-store";
import { collectHistory, restoreHistory, savedCryptoHistory, HistoryError, type Archive } from "./research-history";
import { researchDiscovered, researchMandate } from "./strategist";
import { getStrategistProviderStatus } from "./strategist-llm";

type Store = typeof runtimeStore;
type Report = Awaited<ReturnType<typeof researchMandate>>;
export interface PortfolioRecord {
  live: boolean;
  monitored?: Holding;
  study?: { address: string; archive: Archive; report: Awaited<ReturnType<typeof researchDiscovered>> };
  retryAfter?: number;
  researchMode?: "ai" | "running" | "offline";
  walletSource?: "phantom" | "model";
  revision: string;
  owner: string | null;
  signerHash: string;
  outside: Balances;
  plan: Portfolio;
  reports: Record<string, Report>;
}

export function portfolioView(store: Store = runtimeStore): PortfolioView {
  const record = store.readPortfolio();
  const configuredOwner = getProposalOwner()?.toBase58() ?? null;
  return {
    assets, configuredOwner, owner: record ? record.owner : configuredOwner,
    livePrices: Boolean(process.env.COINGECKO_API_KEY?.trim()),
    ownerTokenRequired: Boolean(process.env.STRATEGIST_OWNER_TOKEN?.trim()),
    checkIntervalMs: 300_000, aiConfigured: getStrategistProviderStatus().configured,
    portfolio: record?.plan ?? null,
  };
}

export function parsePortfolioRequest(input: Record<string, unknown>, monitored?: Holding): PortfolioRequest {
  const { action, id, mint, amount, mandate, stopLossPct } = input;
  if (action === "start") {
    const asset = assets.find(a => a.mint === mint) ?? (monitored?.mint === mint ? monitored : undefined);
    if (Object.keys(input).length !== (Object.hasOwn(input, "wallet") ? 6 : 5) || !asset || !validAmount(amount, asset.decimals) ||
        (mandate !== "preserve" && mandate !== "yield") || typeof stopLossPct !== "number" ||
        !(stopLossPct > 0 && stopLossPct < 100) || 1 - stopLossPct / 100 === 1) {
      throw new RuntimeInputError("Choose a supported asset, an exact positive token amount, a mandate and a stop between 0 and 100%.");
    }
    const wallet = input.wallet === null ? null : Object.hasOwn(input, "wallet") ? walletKey(input.wallet).toBase58() : undefined;
    return { action, mint: asset.mint, amount, mandate, stopLossPct, ...(wallet !== undefined && { wallet }) };
  }
  if (Object.keys(input).length === 2 && (action === "check" || action === "research" || action === "reset")
      && typeof id === "string" && id.length) return { action, id };
  throw new RuntimeInputError("Invalid portfolio action or missing plan ID.");
}

function mandateOf({ mint, amount, mandate, stopLossPct }: Mandate): Mandate {
  return { mint, amount, mandate, stopLossPct };
}

function summary(poolName: string, report: Report): NonNullable<Portfolio["research"]> {
  const { card } = report;
  const labels = {
    sample: "sample size", oos_edge: "held-out performance", concentration: "reliance on a single day or start date",
    train_consistency: "training consistency", drawdown: "drawdown", dead_pool: "depleted pool protection",
    depth_sensitivity: "liquidity stress",
  };
  const failed = card?.gates.filter(g => !g.passed).map(g => labels[g.id]);
  const blueprint = card?.overrides.blueprint;
  const design = blueprint ? [
    !blueprint.equitySession ? "Use pool prices" : blueprint.equitySession === "confirmed_post" ? "Hold through confirmed after-hours trading" : "Withdraw before the close",
    blueprint.entry === "recovery" ? "wait for two rising closes" : "enter when eligible",
    { centered: "center the range", reference: "follow the stock price", trend: "follow the trend", reversion: "lean against the trend" }[blueprint.range],
  ].join(", ") + ". " : "";
  return {
    poolName, mode: report.model ? "ai" : "offline", verdict: card?.verdict ?? "abstained",
    reason: design + (failed?.length ? "Failed checks include " + [...new Set(failed)].join(", ") + "." : report.rationale),
    testDeltaVsHoldUsd: card ? Math.round((card.test.candidatePnlUsd - card.test.holdPnlUsd) * 100) / 100 : null,
  };
}

async function researchNewAsset(record: PortfolioRecord, policy: PolicyConfig, claimModel: () => Promise<void>, signal?: AbortSignal) {
  const { plan, monitored } = record;
  if (!monitored || record.study || plan.stoppedAt || plan.status === "paused") return;
  if (record.retryAfter && Date.now() < record.retryAfter) return;
  // Select once, before comparing any P&L. Never shop for another pool after a failed test.
  const candidates = plan.candidates.filter(row => {
    const known = getPoolByAddress(row.poolAddress);
    return !known || (known.assetClass === "crypto" &&
      [known.tokenX.address, known.tokenY.address].includes(monitored.mint));
  });
  const venue = candidates.find(row => row.lpFeeRate != null && (row.tvlUsd ?? 0) > 0) ?? candidates[0];
  if (!venue) {
    plan.reason = "No matching Meteora pool to replay. Discovery will continue on the next check.";
    return;
  }
  try {
    const liveArchive = record.live ? await collectHistory(monitored, venue.poolAddress, signal) : null;
    const snapshot = liveArchive ? restoreHistory(liveArchive, monitored.mint, venue.poolAddress)
      : savedCryptoHistory(monitored.mint, venue.poolAddress);
    const archive: Archive = liveArchive ?? { source: "v1", sha256: snapshot.manifestSha256 };
    signal?.throwIfAborted();
    const useModel = record.researchMode === "ai" && getStrategistProviderStatus().configured;
    if (useModel) await claimModel();
    const report = await researchDiscovered(mandateOf(plan), snapshot, policy, useModel, signal);
    signal?.throwIfAborted();
    const pool = snapshot.pools[0].pool;
    const study = { address: pool.address, archive, report };
    if (Buffer.byteLength(JSON.stringify(study)) > 900_000) throw new HistoryError("The replay exceeded the storage limit.");
    record.study = study;
    delete record.researchMode;
    delete record.retryAfter;
    plan.research = {
      ...summary(pool.name, report),
      history: { sha256: archive.sha256, fetchedAt: snapshot.manifest.generatedAt,
        reference: pool.equityTicker ?? null, fallback: report.fallback, model: report.model,
        designs: report.trials.map(t => t.title),
        selected: report.card?.title ?? null,
        trainingHours: report.card?.realTrainBars ?? null, testHours: report.card?.realTestBars ?? null,
        test: report.card ? {
          strategy: report.card.test.candidatePnlUsd, hold: report.card.test.holdPnlUsd,
          baseline: report.card.test.defaultPnlUsd, staticRange: report.card.test.staticRangePnlUsd,
        } : null },
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof RuntimeConflictError) throw error;
    const reason = error instanceof HistoryError ? error.message : "Couldn’t collect or verify this pool’s history.";
    record.retryAfter = Date.now() + 3_600_000;
    plan.reason = reason + " Monitoring continues. Research will retry in an hour.";
  }
}

/** Reproduce saved trials and the nominee without data feeds, a model or a signer. */
export function verifyPortfolioStudy(store: Store = runtimeStore) {
  const record = store.readPortfolio();
  if (!record?.study) throw new RuntimeInputError("No completed discovery research in the current plan.");
  const { address, archive, report } = record.study;
  const mandate = mandateOf(record.plan);
  const snapshot = restoreHistory(archive, mandate.mint, address);
  const owner = ownerPolicyForVerification(store.readPolicy());
  if (canonicalSha256(owner) !== report.ownerPolicySha256) throw new RuntimeConflictError("Owner policy changed since the study.");
  const input = { snapshot, mandate, poolAddress: address, snapshotSha256: archive.sha256,
    ownerPolicy: { ...owner, allowedPoolAddresses: [address] } };
  const { trials, card } = report;
  if (trials.length < 2 || trials.length > 3) throw new RuntimeInputError("Invalid trial count.");
  for (const trial of trials) {
    const train = evaluateTrainingOnly({ ...input, profileId: "unproven", proposalId: "training",
      title: trial.title, rationale: "Training exploration", overrides: trial.overrides });
    if (trial.poolAddress !== address || canonicalSha256(train) !== canonicalSha256(trial.train)) {
      throw new RuntimeInputError("Stored training result does not match replay.");
    }
  }
  if (card) {
    const replay = verifyStrategyProposal({ ...card, ...input });
    if (!trials.some(t => t.title === card.title && canonicalSha256(t.overrides) === canonicalSha256(card.overrides)) ||
        canonicalSha256(card) !== canonicalSha256(replay)) {
      throw new RuntimeInputError("Stored scorecard does not match replay.");
    }
  }
  return { snapshotSha256: archive.sha256, trials: trials.length, verdict: card?.verdict ?? "abstained" };
}

function approvedPolicies(record: PortfolioRecord, policy: PolicyConfig, discovery: Discovery) {
  const eligible = new Map<string, PolicyConfig>();
  const owner = ownerPolicyForVerification(policy);
  const mandate = mandateOf(record.plan);
  for (const [address, report] of Object.entries(record.reports)) {
    const card = report.card;
    const row = discovery.rows.find(p => p.poolAddress === address);
    if (!row || !discovery.caps.has(address)) continue;
    if (!card || card.verdict !== "approved") {
      row.reason = "No strategy passed verification for this plan.";
      continue;
    }
    if (card.poolAddress !== address || card.ownerPolicySha256 !== canonicalSha256(owner) ||
        canonicalSha256(card.mandate) !== canonicalSha256(mandate)) continue;
    const snapshot = loadSnapshot(DEFAULT_SNAPSHOT_DIR, true);
    if (card.snapshotSha256 !== snapshot.manifestSha256) continue;
    const verified = verifyStrategyProposal({ ...card, mandate, snapshot, ownerPolicy: owner });
    if (verified.verdict !== "approved" || verified.scorecardSha256 !== card.scorecardSha256) continue;
    const effective = { ...owner, ...validatePoolOverrides(verified.overrides, owner, address) };
    eligible.set(address, effective);
    discovery.caps.set(address, Math.min(discovery.caps.get(address)!, effective.maxCapitalPerPoolUsd));
  }
  return eligible;
}

async function planActions(record: PortfolioRecord, policy: PolicyConfig, observation: Inventory, discovery: Discovery) {
  const { plan } = record;
  const owner = record.owner ? getProposalOwner() : undefined;
  const proposals: Record<string, RuntimeProposal> = {};
  const eligible = plan.stoppedAt ? new Map<string, PolicyConfig>() : approvedPolicies(record, policy, discovery);
  const caps = new Map<string, number>();
  for (const [address, cap] of discovery.caps) {
    if (eligible.has(address) && !observation.positions[address]) caps.set(address, cap);
  }
  // Transfers into the wallet must not refill the original mandate's budget.
  const deployed = Object.values(observation.values).reduce((sum, usd) => sum + usd, 0);
  const available = Math.min(observation.base, Math.max(0, plan.amount - (deployed + observation.quoteUsd) / plan.priceUsd));
  const amounts = allocate(plan, available, plan.priceUsd, caps);
  const ts = Math.floor(Date.now() / 3600000) * 3600;
  const readMarket = createLiveMarketReader(ts, ownerPolicyForVerification(policy));
  const preserve = plan.mandate === "preserve";
  let idle = observation.base;
  for (const row of plan.candidates) {
    const address = row.poolAddress;
    const pool = getPoolByAddress(address);
    const positions = observation.positions[address];
    const amount = amounts.get(address);
    const effective = eligible.get(address);
    if (!pool || (!positions && !amount)) continue;
    try {
      if (positions && (!effective || row.currentUsd > (discovery.caps.get(address) ?? 0) ||
          (preserve && observation.base < plan.amount * 0.9))) {
        row.action = "withdraw";
        row.reason = plan.stoppedAt ? "Stop reached. Withdraw liquidity to idle tokens." : "Exposure or eligibility changed. Withdraw to idle tokens.";
        if (owner && policy.allowTokenizedStocksLive && policy.allowedPoolAddresses.includes(address)) {
          const transactions: RuntimeProposal["transactions"] = [];
          for (const position of positions) {
            const { additionalTransactions, ...first } = await buildUnsignedDlmmCloseTx({ owner, poolAddress: address, position: position.publicKey });
            transactions.push(...[first, ...additionalTransactions].map(tx => ({ ...tx, kind: "meteora" as const })));
          }
          proposals[address] = { status: "unsigned", transactions };
        }
        continue;
      }
      if (!effective) continue;
      const { frame, currentPrice } = await readMarket(pool, "live");
      const active = positions && markOnchainPosition(positions, frame, currentPrice);
      const before = active?.state ?? createAgentState(address, 0, { x: amount!, y: 0 });
      if (!active && (amount! * frame.bar.usdClose > effective.maxCapitalPerPoolUsd ||
          Math.abs(frame.bar.usdClose / plan.priceUsd - 1) * 100 > effective.maxSourceDisagreementPct)) {
        row.reason = "Pool price diverges from the portfolio mark or exceeds the capital limit.";
        continue;
      }
      const step = evaluatePositionStep(before, frame, effective, { preserve, stopUsd: plan.stopUsd, portfolioUsd: plan.valueUsd });
      const entering = "lowerBinId" in step.action;
      const withdrawing = !!active && !step.nextState.position;
      row.action = withdrawing ? "withdraw" : active ? "hold" : entering ? "open" : "idle";
      row.reason = step.receipt?.reason ?? (active ? "Hold existing liquidity." : "Wait for an eligible market session.");
      if (owner && step.receipt && (entering || withdrawing)) {
        const tx = await buildUnsignedProposal({
          frame, receipt: step.receipt, before, after: step.nextState, policy: effective,
          context: { owner, forbidSwap: preserve, managedPositions: positions?.map(p => p.publicKey) ?? [],
            positionSigners: (proposalConfig("SOLANA_POSITION_SIGNERS")[address] ?? [])
              .filter(key => !positions?.some(position => position.publicKey.equals(key))),
            withdrawable: active?.withdrawable, simulate: false },
        });
        proposals[address] = tx;
        if (tx.status !== "unsigned") {
          row.reason = tx.message ?? "Unable to prepare the proposed action.";
          if (!active) row.action = "idle";
          continue;
        }
      }
      if (row.action === "open") {
        row.allocatedAmount = amount!;
        idle -= amount!;
      } else if (row.action === "hold") row.allocatedAmount = row.currentUsd / plan.priceUsd;
    } catch {
      row.action = positions ? "withdraw" : "idle";
      row.reason = positions ? "Review withdrawal manually. No transaction prepared." : "Could not verify the market or build a proposal.";
    }
  }
  plan.idleAmount = Math.max(0, idle);
  return proposals;
}

export async function runPortfolio(raw: PortfolioRequest | Record<string, unknown>, store: Store = runtimeStore, signal?: AbortSignal) {
  const previous = store.readPortfolio();
  let monitored = previous?.monitored;
  if (raw.action === "start" && !previous && raw.wallet === null && typeof raw.mint === "string" &&
      !assets.some(a => a.mint === raw.mint)) {
    monitored = await simulationAsset(raw.mint, signal);
  } else if (raw.action === "start" && !previous && typeof raw.wallet === "string" &&
      typeof raw.mint === "string" && !assets.some(a => a.mint === raw.mint)) {
    const configured = getProposalOwner();
    if (configured && !walletKey(raw.wallet).equals(configured)) throw new RuntimeInputError("Wallet mismatch.");
    // Resolve from Solana again, never from the client or a ticker.
    const scan = await walletHoldings(raw.wallet, signal);
    monitored = scan.holdings.find(a => a.mint === raw.mint);
    if (!monitored || monitored.precisionLimited) throw new RuntimeInputError("No supported spendable balance for this mint.");
  }
  const input = parsePortfolioRequest({ ...raw }, monitored);
  if (monitored && input.action === "research") throw new RuntimeInputError("This replay runs automatically once per plan.");
  const policy = store.readPolicy();
  if (input.action === "start" ? previous !== null : previous?.plan.id !== input.id) {
    throw new RuntimeConflictError("This plan is no longer current. Refresh and try again.");
  }
  // A Phantom connection supplies a public watch address only. It never replaces
  // a configured signer, changes the owner policy, or grants signing rights.
  const configured = getProposalOwner();
  const walletSource = input.action === "start"
    ? input.wallet === null ? "model" : input.wallet ? "phantom" : undefined
    : previous?.walletSource;
  const owner = walletSource === "model" ? undefined : walletSource === "phantom"
    ? walletKey(input.action === "start" ? input.wallet : previous?.owner) : configured;
  if (configured && owner && !configured.equals(owner)) {
    throw new RuntimeInputError("Connect the wallet configured for this Ranger installation or use a simulation.");
  }
  const ownerKey = owner?.toBase58() ?? null;
  const signers = owner ? proposalConfig("SOLANA_POSITION_SIGNERS") : {};
  const keys = Object.values(signers).flat().map(String);
  if (new Set(keys).size !== keys.length) throw new RuntimeInputError("Use distinct position signers across pools.");
  const signerHash = canonicalSha256(signers);
  if (previous && (previous.owner !== ownerKey || previous.signerHash !== signerHash)) {
    throw new RuntimeConflictError("The configured wallet or position signers changed. Restore them before continuing.");
  }
  if (input.action === "reset") {
    if (!monitored && owner && Object.keys((await inventory(previous!.plan, owner, previous!.outside)).positions).length) {
      throw new RuntimeConflictError("Withdraw the plan’s remaining liquidity before ending it.");
    }
    await store.savePortfolio(previous, null, policy);
    return portfolioView(store);
  }
  const mandate = mandateOf(input.action === "start" ? input : previous!.plan);
  const { mint, amount, stopLossPct } = mandate;
  const live = !!process.env.COINGECKO_API_KEY?.trim();
  const now = new Date().toISOString();
  let observed: Inventory;
  try {
    if (previous && live !== previous.live) throw new RuntimeConflictError("Price mode changed.");
    observed = monitored ? await inventory(mandate, owner, previous?.outside, monitored)
      : await inventory(mandate, owner, previous?.outside);
    if (previous && Date.parse(observed.asOf) < Date.parse(previous.plan.asOf)) throw new Error("Older mark");
  } catch (error) {
    if (!previous) throw error;
    const paused = structuredClone(previous);
    paused.revision = randomUUID();
    Object.assign(paused.plan, { checkedAt: now, source: "unavailable", status: paused.plan.stoppedAt ? "stopped" : "paused",
      reason: "Missing current prices or wallet data. Values are from the last check. No new entries." });
    paused.plan.candidates = [];
    await store.savePortfolio(previous, paused, policy);
    return portfolioView(store);
  }
  const holdUsd = amount * observed.priceUsd;
  const valueUsd = observed.base * observed.priceUsd + observed.quoteUsd +
    Object.values(observed.values).reduce((sum,v) => sum + v, 0);
  const startUsd = previous?.plan.startUsd ?? holdUsd;
  const stopUsd = startUsd * (1 - stopLossPct / 100);
  const stopped = stopReached(valueUsd, stopUsd, previous?.plan.stoppedAt ?? null);
  // Do not invalidate a pending scorecard with a concurrent timer tick. A
  // crossed stop still wins, and a crashed run can resume without more billing.
  if (!stopped && previous?.researchMode === "running" && (previous.retryAfter ?? 0) > Date.now()) {
    return portfolioView(store);
  }
  const plan: Portfolio = {
    ...mandate, id: previous?.plan.id ?? randomUUID(), symbol: monitored?.symbol ?? assets.find(a => a.mint === mint)!.symbol,
    ...(monitored && { watchOnly: true }),
    startedAt: previous?.plan.startedAt ?? now, checkedAt: now, mode: owner ? "wallet" : "model",
    source: live ? "live" : "snapshot", asOf: observed.asOf, status: stopped ? "stopped" : "idle",
    reason: stopped ? "Stop reached. Withdraw LP to idle tokens. Entries are locked until the plan ends."
      : "Hold the stock. No eligible entry passed every check.",
    startUsd, priceUsd: observed.priceUsd, valueUsd, holdUsd, stopUsd,
    stoppedAt: stopped ? previous?.plan.stoppedAt ?? now : null, idleAmount: observed.base,
    candidates: [], research: previous?.plan.research ?? null,
  };
  const record: PortfolioRecord = {
    plan, live, walletSource, monitored, study: previous?.study, retryAfter: previous?.retryAfter,
    researchMode: previous ? previous.researchMode : monitored && getStrategistProviderStatus().configured ? "ai" : undefined,
    revision: randomUUID(), owner: ownerKey, signerHash, outside: observed.outside, reports: { ...previous?.reports },
  };
  let discovery: Discovery = { rows: [], caps: new Map() };
  if (!stopped) {
    try {
      discovery = await discover(mint, ownerPolicyForVerification(policy), live, signal);
    } catch {
      plan.status = "paused";
      plan.reason = "Discovery unavailable. No new entries.";
    }
  }
  plan.candidates = discovery.rows;
  // Dynamic studies are separate from the reports used for allocation and signing.
  if (monitored) {
    let expected = previous;
    if (record.researchMode === "running") record.researchMode = "offline";
    if (stopped) plan.reason = "Stop reached. Monitoring is locked. No tokens were sold.";
    else if (plan.status !== "paused") {
      plan.reason = "Research only. This plan cannot allocate or move funds.";
      if (record.retryAfter && record.retryAfter > Date.now() && previous) plan.reason = previous.plan.reason;
      await researchNewAsset(record, policy, async () => {
        // Reserve the single provider run before billing. Parallel tabs and the
        // local watcher cannot spend twice, even if the first request disconnects.
        record.researchMode = "offline";
        const claim: PortfolioRecord = { ...record, researchMode: "running", revision: randomUUID(), retryAfter: Date.now() + 180_000,
          plan: { ...plan, reason: "Testing strategies. No funds move. Interrupted runs resume with fixed designs." } };
        await store.savePortfolio(previous, claim, policy);
        expected = claim;
      }, signal);
    }
    signal?.throwIfAborted();
    await store.savePortfolio(expected, record, policy);
    return portfolioView(store);
  }
  for (const [address, usd] of Object.entries(observed.values)) {
    const found = plan.candidates.find(c => c.poolAddress === address);
    if (found) found.currentUsd = usd;
    else plan.candidates.push({ poolAddress: address, poolName: getPoolByAddress(address)!.name, tier: "unverified", score: null,
      reason: "Existing position missing from discovery.", action: "withdraw", allocatedAmount: 0, currentUsd: usd, source: "" });
  }
  if (stopped) {
    stopCandidates(plan.candidates);
    // Persist the stop before attempting fallible RPC work. Recovery never clears the latch.
    await store.savePortfolio(previous, record, policy);
    const proposals = await planActions(record, policy, observed, discovery);
    if (store.readPortfolio()?.revision !== record.revision) throw new RuntimeConflictError("Plan changed while preparing withdrawals.");
    return { ...portfolioView(store), portfolio: plan, proposals };
  }
  const researchable = plan.candidates.filter(row => {
    const pool = getPoolByAddress(row.poolAddress);
    return pool?.tokenX.address === mint && pool.category !== "dead" && policy.allowedPoolAddresses.includes(pool.address);
  });
  if (input.action === "research") {
    const row = researchable.find(r => !record.reports[r.poolAddress]?.model) ?? researchable[0];
    if (!row) throw new RuntimeInputError("No discovered venue has eligible stock history for research.");
    const report = await researchMandate(mandate, row.poolAddress, policy, signal);
    record.reports[row.poolAddress] = report;
    plan.research = summary(row.poolName, report);
  } else {
    for (const row of researchable) {
      if (record.reports[row.poolAddress] || !discovery.caps.has(row.poolAddress)) continue;
      const report = await researchMandate(mandate, row.poolAddress, policy, signal, true);
      record.reports[row.poolAddress] = report;
      plan.research ??= summary(row.poolName, report);
    }
  }
  if (live && Date.now() - Date.parse(plan.asOf) > 300_000) {
    plan.status = "paused";
    plan.reason = "The price expired during research. Check again before allocating.";
  }
  const proposals = live && plan.status !== "paused" ? await planActions(record, policy, observed, discovery) : {};
  if (plan.candidates.some(c => c.action === "open" || c.action === "hold")) {
    plan.status = "allocated";
    plan.reason = "Proposed allocation only. No transactions were broadcast.";
  } else if (!live) plan.reason = "Historical snapshot only. A live price is required for entry.";
  else if (plan.status !== "paused" && plan.candidates.some(c => c.action === "withdraw")) plan.reason = "Review withdrawal to idle tokens before reallocating.";
  signal?.throwIfAborted();
  await store.savePortfolio(previous, record, policy);
  return { ...portfolioView(store), proposals };
}

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as runRoute } from "../src/app/api/strategist/run/route";
import { POST as applyRoute } from "../src/app/api/strategist/apply/route";
import { DEFAULT_POLICY, validatePoolOverrides } from "../src/engine/policy";
import { TRACKED_POOLS } from "../src/lib/pools";
import * as verifier from "../src/replay/verifier";
import { canonicalSha256 } from "../src/replay/verifier";
import * as transactionBuilder from "../src/server/agent-proposal";
import { createRuntimeStore } from "../src/server/runtime-store";
import { applyVerifiedProposal, getStrategistDossier, runStrategist, type StrategistDossier } from "../src/server/strategist";
import { objectSchema, runStrategistToolLoop, type StrategistTool } from "../src/server/strategist-llm";

const anthropic = { ANTHROPIC_API_KEY: "anthropic-test" };
const openai = { OPENAI_API_KEY: "openai-test", STRATEGIST_BASE_URL: "https://example.com/v1" };
const finalSchema = objectSchema({ proposals: { type: "array", maxItems: 3, items: { type: "string" } } });
const final = { proposals: [] };
const anthropicFinal = () => Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(final) }] });
const anthropicCalls = (count: number, name = "inspect", input: object = {}, start = 0) => Response.json({
  stop_reason: "tool_use", content: Array.from({ length: count }, (_, i) => ({ type: "tool_use", id: `call_${start + i}`, name, input })),
});
const options = { system: "System", prompt: "User", finalSchema };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("LLM tool loop", () => {
  const tool: StrategistTool = {
    name: "inspect", description: "Inspect pool", inputSchema: objectSchema({}), run: () => ({ train: 42 }),
  };

  it("pairs Anthropic tool results immediately in one user message", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(anthropicCalls(2)).mockResolvedValueOnce(anthropicFinal());
    const result = await runStrategistToolLoop({ ...options, tools: [tool], fetcher, env: anthropic });
    expect(result).toMatchObject({ final, provider: "anthropic", model: "claude-sonnet-5-5", turns: 2, toolCalls: 2 });
    const [url, init] = fetcher.mock.calls[1];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init?.headers).toMatchObject({ "anthropic-version": "2023-06-01" });
    expect(JSON.parse(String(init?.body)).messages.at(-1)).toEqual({
      role: "user", content: ["call_0", "call_1"].map((id) => ({
        type: "tool_result", tool_use_id: id, content: '{"train":42}',
      })),
    });
  });

  it("pairs OpenAI-compatible function results by call ID", async () => {
    const mock = (finish_reason: string, message: object) => Response.json({ choices: [{ finish_reason, message }] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(mock("tool_calls", {
      content: null, role: "assistant", tool_calls: [{ id: "q", type: "function", function: { name: "inspect", arguments: "{}" } }],
    })).mockResolvedValueOnce(mock("stop", { content: JSON.stringify(final) }));
    const result = await runStrategistToolLoop({ ...options, tools: [tool], fetcher, env: openai });
    expect(result).toMatchObject({ final, provider: "openai", model: "gpt-5.4-mini", turns: 2 });
    const [url, init] = fetcher.mock.calls[1];
    expect(url).toBe("https://example.com/v1/chat/completions");
    expect(JSON.parse(String(init?.body)).messages.at(-1)).toEqual({
      role: "tool", tool_call_id: "q", content: '{"train":42}',
    });
  });

  it("routes OPENCODE_GO_API_KEY to OpenCode Go DeepSeek Flash with max_tokens and parses fenced JSON", async () => {
    const mock = (finish_reason: string, message: object) => Response.json({ choices: [{ finish_reason, message }] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(mock("stop", {
      content: "```json\n{\"proposals\":[]}\n```",
    }));
    const result = await runStrategistToolLoop({
      ...options, tools: [tool], fetcher, env: { OPENCODE_GO_API_KEY: "oc-go-test" },
    });
    expect(result).toMatchObject({ final, provider: "openai", model: "deepseek-v4.1-flash", turns: 1 });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://opencode.ai/zen/go/v1/chat/completions");
    const sent = JSON.parse(String(init?.body));
    expect(sent.model).toBe("deepseek-v4.1-flash");
    expect(sent.max_tokens).toBe(2048);
    expect(sent.max_completion_tokens).toBeUndefined();
  });

  it("accepts only a single schema-valid terminal submission, never executing a mixed batch", async () => {
    const run = vi.fn(tool.run);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(anthropicCalls(1, "submit_research", final))
      .mockResolvedValueOnce(anthropicCalls(1, "submit_research", { ...final, approve: true }))
      .mockResolvedValueOnce(Response.json({ stop_reason: "tool_use", content: [
        { type: "tool_use", id: "a", name: "inspect", input: {} },
        { type: "tool_use", id: "b", name: "submit_research", input: final },
      ] }));
    const ask = () => runStrategistToolLoop({ ...options, tools: [{ ...tool, run }], fetcher, env: anthropic });
    await expect(ask()).resolves.toMatchObject({ final, toolCalls: 0 });
    await expect(ask()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(ask()).rejects.toMatchObject({ code: "invalid_response" });
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects undeclared tool arguments and out-of-schema final data", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(anthropicCalls(1, tool.name, { unsafe: true }));
    await expect(runStrategistToolLoop({ ...options, tools: [tool], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "invalid_tool_arguments" });
    fetcher.mockResolvedValueOnce(Response.json({ stop_reason: "end_turn",
      content: [{ type: "text", text: '{"proposals":[],"verdict":"approved"}' }] }));
    await expect(runStrategistToolLoop({ ...options, tools: [tool], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("bounds turns, tool calls and candidate simulations", async () => {
    const run = vi.fn(tool.run);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(anthropicCalls(8));
    await expect(runStrategistToolLoop({ ...options, tools: [{ ...tool, run }], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "tool_budget" });
    expect(run).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(anthropicCalls(4, "simulate_strategy_proposal"));
    await expect(runStrategistToolLoop({ ...options, tools: [{ ...tool, name: "simulate_strategy_proposal", run }], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "simulation_budget" });
    let turn = 0;
    fetcher.mockImplementation(async () => anthropicCalls(1, "inspect", {}, turn++));
    await expect(runStrategistToolLoop({ ...options, tools: [{ ...tool, run }], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "turn_budget" });
    expect(run).toHaveBeenCalledTimes(7);
  });

  it("times out a hung provider, hung tool and total run", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const provider = expect(runStrategistToolLoop({ ...options, tools: [tool], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "timeout", message: expect.stringContaining("Provider") });
    await vi.advanceTimersByTimeAsync(25_000);
    await provider;

    fetcher.mockResolvedValueOnce(anthropicCalls(1));
    const hanging = { ...tool, run: () => new Promise(() => {}) };
    const tools = expect(runStrategistToolLoop({ ...options, tools: [hanging], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "timeout", message: expect.stringContaining("Tool") });
    await vi.advanceTimersByTimeAsync(6_000);
    await tools;

    let round = 0;
    fetcher.mockImplementation(() => new Promise((resolve) =>
      setTimeout(() => resolve(anthropicCalls(1, "inspect", {}, round++)), 16_000)));
    const total = expect(runStrategistToolLoop({ ...options, tools: [tool], fetcher, env: anthropic }))
      .rejects.toMatchObject({ code: "timeout", message: expect.stringContaining("Strategist run") });
    await vi.advanceTimersByTimeAsync(90_000);
    await total;
  });
});

describe("strategist dossier application", () => {
  let root: string;
  let store: ReturnType<typeof createRuntimeStore>;
  const address = TRACKED_POOLS[3].address;
  const proposalId = "trend_confirmation";
  const committed = getStrategistDossier(createRuntimeStore(path.join(os.tmpdir(), "ranger-test-missing")));
  function artifact() {
    if (!committed) throw new Error("The committed dossier is required for integration tests.");
    return committed;
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-strategist-"));
    store = createRuntimeStore(root);
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function putForged(change: Partial<StrategistDossier["proposals"][number]>) {
    const { dossierSha256, ...content } = artifact();
    void dossierSha256;
    const proposals = content.proposals.map((scorecard) => scorecard.poolAddress === address && scorecard.proposalId === proposalId
      ? { ...scorecard, ...change } : scorecard);
    const edited = { ...content, proposals };
    await store.writeStrategistDossier({ ...edited, dossierSha256: canonicalSha256(edited) });
  }

  it("falls back offline with no keys or network and records insufficient samples", async () => {
    vi.stubEnv("OPENCODE_GO_API_KEY", "");
    vi.stubEnv("OPENCODE_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const dossier = await runStrategist({ mode: "auto", poolAddress: TRACKED_POOLS[10].address }, store);
    expect(dossier.provenance.mode).toBe("deterministic_fallback");
    expect(dossier.proposals.map(({ verdict }) => verdict)).toEqual(Array(9).fill("insufficient_sample"));
    expect(getStrategistDossier(store)?.dossierSha256).toBe(dossier.dossierSha256);
    expect(fetcher).not.toHaveBeenCalled();
  });

  const anchor = { equitySession: "regular_only", entry: "immediate", range: "centered", recenter: "anchor" };
  const trend = { equitySession: "confirmed_post", entry: "recovery", range: "reference", recenter: "confirmed" };
  const trial = (blueprint: object, index: number, poolAddress = address) =>
    anthropicCalls(1, "simulate_strategy_proposal", { poolAddress, title: `Trial ${index}`, overrides: { blueprint } }, index);
  const select = (selectedTrialId: number, extra = {}) => Response.json({
    stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({
      selectedTrialId, rationale: "Compared drawdowns on training data.", ...extra,
    }) }],
  });

  it("rejects session rules on crypto and reference ranges without a session", () => {
    expect(() => validatePoolOverrides({ blueprint: trend }, DEFAULT_POLICY, TRACKED_POOLS[0].address)).toThrow(/stock/);
    expect(() => validatePoolOverrides({ blueprint: { entry: "immediate", range: "reference", recenter: "anchor" } },
      DEFAULT_POLICY, address)).toThrow(/blueprint/);
  });

  it("defaults to eligible stocks and verifies the selected design using training-only evidence", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(trial(anchor, 1))
      .mockResolvedValueOnce(trial(trend, 2))
      .mockResolvedValueOnce(select(2));
    vi.stubGlobal("fetch", fetcher);
    const dossier = await runStrategist({ mode: "live" }, store);
    const first = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    const offered = JSON.parse(first.messages[0].content).pools;
    expect(offered.map((p: { address: string }) => p.address).sort()).toEqual(
      TRACKED_POOLS.filter(p => p.category === "tokenized_stock").map(p => p.address).sort());
    expect(dossier.research?.stock).toMatchObject({
      ticker: "NVDA", tokenId: "nvidia-xstock", quote: "USDC", cutoffTs: dossier.proposals[0].train.toTs,
    });
    const body = JSON.parse(String(fetcher.mock.calls[2][1]?.body));
    const training = JSON.parse(body.messages.at(-1).content[0].content);
    expect(training).toEqual({ trialId: 2, ...dossier.proposals[0].train });
    expect(training).not.toHaveProperty("test");
    expect(training).not.toHaveProperty("offsetDeltasUsd");
    expect(dossier.provenance).toMatchObject({ mode: "live_llm", simulations: 2 });
    expect(dossier.research?.trials.map((t) => t.overrides.blueprint)).toEqual([anchor, trend]);
    expect(dossier.proposals).toHaveLength(1);
    expect(dossier.proposals[0]).toMatchObject({ title: "Trial 2", overrides: { blueprint: trend }, syntheticOffsetStarts: 7 });
    expect(dossier.proposals[0].tvlSensitivity).toHaveLength(2);
    expect(store.readPolicy().strategyProfiles).toBeUndefined();
  });

  it("rejects untested choices, duplicate behaviors, mixed pools and edited final parameters", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    for (const [second, decision] of [
      [trial(trend, 2), select(3)], [trial(anchor, 2), select(1)],
      [trial({ ...trend, equitySession: "regular_only" }, 2), select(1)],
      [trial(trend, 2, TRACKED_POOLS[4].address), select(1)], [trial(trend, 2), select(2, { overrides: { blueprint: anchor } })],
    ]) {
      vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(trial(anchor, 1))
        .mockResolvedValueOnce(second).mockResolvedValueOnce(decision));
      await expect(runStrategist({ mode: "live" }, store)).rejects.toMatchObject({ code: "invalid_response" });
    }
    expect(store.readStrategistDossier()).toBeNull();
  });

  it("keeps the comparison when the agent abstains and scores no other candidates", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(trial(anchor, 1))
      .mockResolvedValueOnce(trial(trend, 2)).mockResolvedValueOnce(select(0)));
    const dossier = await runStrategist({ mode: "live", poolAddress: address }, store);
    expect(dossier.research?.selectedTrialId).toBe(0);
    expect(dossier.research?.trials).toHaveLength(2);
    expect(dossier.proposals).toEqual([]);
    expect(dossier.portfolio).toEqual([]);
  });

  it("recomputes approved proposals, binds scorecard hashes, invalidates on owner edits, and never builds transactions", async () => {
    const builder = vi.spyOn(transactionBuilder, "buildUnsignedProposal");
    const baseScorecard = artifact().proposals.find((item) => item.poolAddress === address && item.proposalId === proposalId)!;
    const approvedBody = { ...baseScorecard, verdict: "approved" as const };
    const { scorecardSha256: _old, ...approvedContent } = approvedBody;
    void _old;
    const approvedScorecard = { ...approvedContent, scorecardSha256: canonicalSha256(approvedContent) };
    await putForged(approvedScorecard);
    vi.spyOn(verifier, "verifyStrategyProposal").mockReturnValue(approvedScorecard);

    // Rejects a mismatched scorecard hash before touching policy.
    await expect(applyVerifiedProposal({ poolAddress: address, proposalId, scorecardSha256: "c".repeat(64) }, store))
      .rejects.toThrow(/changed/);

    const profile = await applyVerifiedProposal({
      poolAddress: address, proposalId, scorecardSha256: approvedScorecard.scorecardSha256,
    }, store);
    expect(profile.strategyProfiles?.[address]).toMatchObject({
      proposalId, ownerPolicySha256: approvedScorecard.ownerPolicySha256,
      scorecardSha256: approvedScorecard.scorecardSha256, overrides: { blueprint: { entry: "immediate", range: "trend", recenter: "confirmed" } },
    });
    expect(store.readPolicy()).toEqual(profile);

    // Editing the base owner policy automatically invalidates the installed profile rather than keeping it stale.
    const edited = await store.updatePolicy({ maxClosedSpreadPct: 1.5 });
    expect(edited.strategyProfiles).toBeUndefined();
    expect(store.readPolicy().strategyProfiles).toBeUndefined();

    // Re-apply under default policy and test scorecard-bound revert.
    await store.updatePolicy({ maxClosedSpreadPct: DEFAULT_POLICY.maxClosedSpreadPct });
    await applyVerifiedProposal({ poolAddress: address, proposalId, scorecardSha256: approvedScorecard.scorecardSha256 }, store);
    await expect(applyVerifiedProposal({
      poolAddress: address, proposalId, scorecardSha256: "d".repeat(64), action: "remove",
    }, store)).rejects.toThrow(/changed/);
    expect(await applyVerifiedProposal({
      poolAddress: address, proposalId, scorecardSha256: approvedScorecard.scorecardSha256, action: "remove",
    }, store)).not.toHaveProperty("strategyProfiles");
    expect(builder).not.toHaveBeenCalled();
  });

  it("rejects insufficient, forged and stale proposals", async () => {
    await expect(applyVerifiedProposal({ poolAddress: TRACKED_POOLS[7].address, proposalId }, store))
      .rejects.toThrow(/Only approved/);
    await expect(applyVerifiedProposal({ poolAddress: address, proposalId }, store))
      .rejects.toThrow(/Only approved/);
    await putForged({ verdict: "approved", snapshotSha256: "a".repeat(64) });
    await expect(applyVerifiedProposal({ poolAddress: address, proposalId }, store)).rejects.toThrow(/different snapshot/);
    await putForged({ verdict: "approved", scorecardSha256: "b".repeat(64), testDeltaVsDefaultUsd: 100_000 });
    await expect(applyVerifiedProposal({ poolAddress: address, proposalId }, store)).rejects.toThrow(/re-verification/);
    await store.updatePolicy({ maxSwapCostBps: 49 });
    await putForged({ verdict: "approved" });
    await expect(applyVerifiedProposal({ poolAddress: address, proposalId }, store)).rejects.toThrow(/owner policy/);
    expect(store.readPolicy().strategyProfiles).toBeUndefined();
  });

  it("maps cancelled offline runs to HTTP 408 without writing a dossier", async () => {
    vi.stubEnv("STRATEGIST_OWNER_TOKEN", "");
    const controller = new AbortController();
    controller.abort();
    const response = await runRoute(new Request("http://localhost/api/strategist/run", {
      method: "POST", body: JSON.stringify({ mode: "offline" }), signal: controller.signal,
    }));
    expect(response.status).toBe(408);
    expect(await response.json()).toMatchObject({ code: "cancelled" });
  });

  it("authorizes both write routes with a configured bearer token and allows local requests when unset", async () => {
    vi.stubEnv("STRATEGIST_OWNER_TOKEN", "owner-test");
    const request = (host: string, headers = {}) => new Request(`http://${host}/api/strategist/apply`, {
      method: "POST", headers, body: "{}",
    });
    expect((await applyRoute(request("localhost"))).status).toBe(403);
    expect((await runRoute(request("localhost", { Authorization: "Bearer wrong" }))).status).toBe(403);
    expect((await applyRoute(request("ranger.example", { Authorization: "Bearer owner-test" }))).status).toBe(400);
    vi.stubEnv("STRATEGIST_OWNER_TOKEN", "");
    expect((await applyRoute(request("localhost"))).status).toBe(400);
    expect((await applyRoute(request("ranger.example"))).status).toBe(403);
    expect((await applyRoute(request("localhost", { Origin: "http://malicious.example" }))).status).toBe(403);
  });
});

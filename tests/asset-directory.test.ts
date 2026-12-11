import { afterEach, expect, it, vi } from "vitest";
import { assets } from "../src/engine/portfolio";
import { assetDirectory, loadDirectory } from "../src/server/asset-directory";
import * as cg from "../src/server/coingecko";
import saved from "../data/assets/solana.json";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("joins pages by ID, preserves distinct mints with identical tickers, and skips other networks and duplicates", async () => {
  const source = { endpoint: "test", fetchedAt: saved.fetchedAt };
  const extras = saved.assets.filter(a => !assets.some(t => a.mint === t.mint)).slice(0, 2);
  const known = [...assets, ...extras].map((a, i) => ({ id: "item-" + i, mint: a.mint, symbol: "same", name: "Product " + i }));
  const platforms = new Map(known.map(a => [a.id, a.mint]));
  platforms.set("invalid", "bad-mint");
  vi.spyOn(cg, "solanaPlatforms").mockResolvedValue({ ...source, data: platforms });
  const skip = { id: "other-chain", symbol: "same", name: "Product" };
  const pages = vi.spyOn(cg, "tokenizedProducts")
    .mockResolvedValueOnce({ ...source, data: [...known.slice(0, 4), ...Array(246).fill(skip)] })
    .mockResolvedValueOnce({ ...source, data: [...known, { ...skip, id: "invalid" }] });
  const directory = await loadDirectory();
  expect(pages).toHaveBeenCalledTimes(2);
  expect(directory.assets.map(a => a.mint)).toEqual(known.map(a => a.mint));
  expect(directory.assets.slice(-2).map(a => a.symbol)).toEqual(["SAME", "SAME"]);
});

it("uses the dated catalog without network access when no key is configured", async () => {
  vi.stubEnv("COINGECKO_API_KEY", "");
  const platforms = vi.spyOn(cg, "solanaPlatforms");
  const result = await assetDirectory();
  expect(result.source).toBe("saved");
  expect(result.assets.length).toBeGreaterThan(assets.length);
  expect(new Set(result.assets.map(a => a.mint)).size).toBe(result.assets.length);
  expect(platforms).not.toHaveBeenCalled();
});

it("never publishes a partial refresh when the provider fails", async () => {
  vi.stubEnv("COINGECKO_API_KEY", "fixture");
  vi.spyOn(cg, "solanaPlatforms").mockRejectedValue(new Error("network failure"));
  vi.spyOn(cg, "tokenizedProducts").mockResolvedValue({ data: [], endpoint: "test", fetchedAt: saved.fetchedAt });
  expect((await assetDirectory()).source).toBe("saved");
});

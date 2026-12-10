import { DashboardShell } from "@/components/dashboard-shell";
import { trimScorecard } from "@/components/types";
import { parseView } from "@/components/view";
import { TRACKED_POOLS } from "@/lib/pools";
import { getOverview, getPositions, getReceipts, getScorecard } from "@/server/dashboard-data";
import { runtimeStore } from "@/server/runtime-store";

// Reads the replay artifacts and runtime state on each request: first paint needs no client fetch,
// and the build never touches the network or a stale clock.
export const dynamic = "force-dynamic";

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // `?tab=positions|receipts|scorecard` and, for Receipts, `?pool=<address>` deep-link straight to a view.
  const params = await searchParams;
  const view = parseView(first(params.tab));
  const poolParam = first(params.pool);
  const pool = view === "receipts" && TRACKED_POOLS.some((p) => p.address === poolParam) ? poolParam! : null;
  const receiptsQuery = new URLSearchParams({ limit: "50" });
  if (pool) receiptsQuery.set("pool", pool);

  const [overview, positions, receipts, scorecard] = await Promise.all([
    getOverview(),
    getPositions(),
    getReceipts(receiptsQuery),
    getScorecard(),
  ]);
  return (
    <DashboardShell
      overview={overview}
      positions={positions}
      receipts={receipts}
      scorecard={trimScorecard(scorecard)}
      policy={runtimeStore.readPolicy()}
      initialView={view}
      initialPool={pool}
    />
  );
}

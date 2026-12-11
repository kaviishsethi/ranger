import { DashboardShell } from "@/components/dashboard-shell";
import { trimScorecard } from "@/components/types";
import { parseView } from "@/components/view";
import { TRACKED_POOLS } from "@/lib/pools";
import { getOverview, getPositions, getReceipts, getScorecard, getStrategistView } from "@/server/dashboard-data";
import { runtimeStore } from "@/server/runtime-store";
import { stockHistory } from "@/server/stock-history";

// Reads the replay artifacts and runtime state on each request: first paint needs no client fetch,
// and the build never touches the network or a stale clock.
export const dynamic = "force-dynamic";

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Activity and Backtests share a pool filter. A decision link opens its supporting evidence.
  const params = await searchParams;
  const view = parseView(first(params.tab));
  const poolParam = first(params.pool);
  const pool = (view === "receipts" || view === "scorecard") && TRACKED_POOLS.some((p) => p.address === poolParam) ? poolParam! : null;
  const receiptParam = first(params.decision ?? params.receipt);
  const receipt = view === "receipts" && receiptParam && /^[\w:.-]{1,200}$/.test(receiptParam) ? receiptParam : null;
  const source = first(params.source);
  const receiptSource = source === "runtime" || source === "replay" ? source : undefined;
  const receiptsQuery = new URLSearchParams({ limit: "50" });
  if (pool && view === "receipts") receiptsQuery.set("pool", pool);

  const [overview, positions, receipts, scorecard] = await Promise.all([
    getOverview(),
    getPositions(),
    getReceipts(receiptsQuery),
    getScorecard(),
  ]);
  const strategist = getStrategistView();
  return (
    <DashboardShell
      stocks={stockHistory()}
      overview={overview}
      positions={positions}
      receipts={receipts}
      scorecard={trimScorecard(scorecard)}
      strategist={strategist}
      policy={runtimeStore.readPolicy()}
      initialView={view}
      initialPool={pool}
      initialReceipt={receipt}
      initialReceiptSource={receiptSource}
    />
  );
}

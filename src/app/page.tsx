import { DashboardShell } from "@/components/dashboard-shell";
import { trimScorecard } from "@/components/types";
import { getOverview, getPositions, getReceipts, getScorecard } from "@/server/dashboard-data";
import { runtimeStore } from "@/server/runtime-store";

// Reads the replay artifacts and runtime state on each request: first paint needs no client fetch,
// and the build never touches the network or a stale clock.
export const dynamic = "force-dynamic";

export default async function Home() {
  const [overview, positions, receipts, scorecard] = await Promise.all([
    getOverview(),
    getPositions(),
    getReceipts(new URLSearchParams({ limit: "50" })),
    getScorecard(),
  ]);
  return (
    <DashboardShell
      overview={overview}
      positions={positions}
      receipts={receipts}
      scorecard={trimScorecard(scorecard)}
      policy={runtimeStore.readPolicy()}
    />
  );
}

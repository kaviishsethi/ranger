/** Starts Ranger's background loops when the production server boots. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startAgentLoop } = await import("./server/agent-wallet");
  startAgentLoop();
  if (process.env.NODE_ENV !== "production") return;
  const { startTrackedPoolLoop } = await import("./server/agent-runner");
  startTrackedPoolLoop();
}

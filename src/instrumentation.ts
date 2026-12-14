/** Starts Ranger's agent-wallet loop when the Node.js server boots. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startAgentLoop } = await import("./server/agent-wallet");
  startAgentLoop();
}

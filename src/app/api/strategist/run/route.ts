import { apiResponse, readRequestObject } from "@/server/api";
import { RuntimeInputError } from "@/server/runtime-store";
import { requireStrategistOwner, runStrategist } from "@/server/strategist";
import { StrategistLlmError } from "@/server/strategist-llm";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let llmError: StrategistLlmError | undefined;
  let cancelled = false;
  const response = await apiResponse(async () => {
    requireStrategistOwner(request);
    const { mode = "auto", poolAddress } = await readRequestObject(request, true);
    if (mode !== "auto" && mode !== "live" && mode !== "offline") throw new RuntimeInputError("Invalid strategist mode.");
    if (poolAddress !== undefined && typeof poolAddress !== "string") throw new RuntimeInputError("Invalid strategist pool.");
    try {
      return await runStrategist({ mode, poolAddress, signal: request.signal });
    } catch (error) {
      if (error instanceof StrategistLlmError) llmError = error;
      else if (request.signal.aborted || (error instanceof Error && error.name === "AbortError")) cancelled = true;
      throw error;
    }
  }, "Strategist run failed.");
  if (cancelled) {
    return Response.json({ code: "cancelled", error: "Strategist run was cancelled." }, { status: 408, headers: { "cache-control": "no-store" } });
  }
  if (!llmError) return response;
  const status = llmError.code === "timeout" ? 504 : llmError.code === "provider_unconfigured" ? 503
    : llmError.code === "cancelled" ? 408 : 502;
  return Response.json({ code: llmError.code, error: llmError.message }, { status, headers: { "cache-control": "no-store" } });
}

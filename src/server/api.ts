import { isObject } from "./http";
import { LiveExecutionError, RuntimeConflictError, RuntimeInputError } from "./runtime-store";

// Next may normalize a loopback IP to localhost in request.url. Match the
// browser's actual Host as well, without accepting a different origin or port.
export function sameOrigin(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const origin = request.headers.get("origin");
  return origin === null || origin === url.protocol + "//" + host;
}

export async function readRequestObject(request: Request, emptyAllowed = false) {
  let body: unknown;
  try {
    const text = await request.text();
    body = emptyAllowed && !text.trim() ? {} : JSON.parse(text);
  } catch {
    throw new RuntimeInputError("Request body must contain valid JSON.");
  }
  if (!isObject(body)) throw new RuntimeInputError("Request body must be a JSON object.");
  return body;
}

/** Logs a server error for Railway, with RPC keys in URLs redacted. */
export function logError(scope: string, error: unknown) {
  const text = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(`[${scope}]`, text.replace(/api-key=[^&\s"']+/g, "api-key=***"));
}

export async function apiResponse(work: () => unknown, fallback = "The request failed.", fallbackStatus = 500) {
  try {
    return Response.json(await work(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof RuntimeInputError || error instanceof RuntimeConflictError || error instanceof LiveExecutionError) {
      const status = error instanceof RuntimeConflictError ? 409 : error instanceof LiveExecutionError ? 403 : 400;
      return Response.json({ error: error.message }, { status });
    }
    logError("api", error);
    return Response.json({ error: fallback }, { status: fallbackStatus });
  }
}

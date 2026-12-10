import { isObject } from "./http";
import { LiveExecutionError, RuntimeConflictError, RuntimeInputError } from "./runtime-store";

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

export async function apiResponse(work: () => unknown, fallback = "The request failed.", fallbackStatus = 500) {
  try {
    return Response.json(await work(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof RuntimeInputError || error instanceof RuntimeConflictError || error instanceof LiveExecutionError) {
      const status = error instanceof RuntimeConflictError ? 409 : error instanceof LiveExecutionError ? 403 : 400;
      return Response.json({ error: error.message }, { status });
    }
    return Response.json({ error: fallback }, { status: fallbackStatus });
  }
}

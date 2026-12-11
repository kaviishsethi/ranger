export async function request(endpoint: string, init: RequestInit = {}): Promise<Response> {
  const timeout = AbortSignal.timeout(15_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    return await fetch(endpoint, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch {
    init.signal?.throwIfAborted();
    throw new Error(`${new URL(endpoint).hostname} request failed`);
  }
}

export async function readJson(response: Response, endpoint: string): Promise<unknown> {
  const host = new URL(endpoint).hostname;
  if (!response.ok) throw new Error(`${host} returned HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${host} returned invalid JSON`);
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readObject(value: unknown, field: string): Record<string, unknown> {
  if (!isObject(value)) throw new Error(`Invalid ${field}: expected an object`);
  return value;
}

export function readArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}: expected an array`);
  return value;
}

export function readNumber(value: unknown, field: string): number {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) {
    throw new Error(`Invalid ${field}: expected a finite number`);
  }
  return number;
}

export function readString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`Invalid ${field}: expected a string`);
  return value;
}

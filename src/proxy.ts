import { NextResponse, type NextRequest } from "next/server";

// Public API routes call CoinGecko, Helius and Jupiter on Ranger's keys. Cap each
// client so one script cannot spend the shared quota and stall every visitor.
// A page load makes about six calls, so people never come near the cap.
const LIMIT = 120;
const WINDOW_MS = 60_000;
const hits = new Map<string, { count: number; reset: number }>();

export function proxy(request: NextRequest) {
  const ip = request.headers.get("x-real-ip")
    ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim()
    ?? "unknown";
  const now = Date.now();
  if (hits.size > 10_000) for (const [key, hit] of hits) if (hit.reset <= now) hits.delete(key);
  let hit = hits.get(ip);
  if (!hit || hit.reset <= now) hits.set(ip, hit = { count: 0, reset: now + WINDOW_MS });
  if (++hit.count <= LIMIT) return NextResponse.next();
  return NextResponse.json(
    { error: "Too many requests. Try again in a minute." },
    { status: 429, headers: { "retry-after": String(Math.ceil((hit.reset - now) / 1000)) } },
  );
}

export const config = { matcher: "/api/:path*" };

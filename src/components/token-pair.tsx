import Image from "next/image";
import type { PoolDescriptor } from "@/lib/types";

/** Local CoinGecko icons for the tracked mints. The adjacent text names both tokens. */
export function TokenPair({ pool }: { pool: PoolDescriptor }) {
  return (
    <span className="tokens" aria-hidden>
      {[pool.tokenX, pool.tokenY].map(({ symbol }) => (
        <Image key={symbol} width={32} height={32} src={`/tokens/${symbol}.webp`} unoptimized alt="" />
      ))}
    </span>
  );
}

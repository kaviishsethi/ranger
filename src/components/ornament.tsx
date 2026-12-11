// Belle Époque architectural ornament, drawn as exact vector geometry: the rosette halo around the mark, the arched
// crest over lead plates, and the lily-bud fleuron between page blocks. Decorative only, always aria-hidden.
import clsx from "clsx";

/** The Ranger mark (public/logo.svg, its own ink and burnt ochre) inside a gilt and rose-petal halo. */
export function RosetteMedallion({ size = 36, className }: { size?: number; className?: string }) {
  const petals = [0, 45, 90, 135, 180, 225, 270, 315];
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden className={clsx("shrink-0", className)}>
      <circle cx="20" cy="20" r="19.25" fill="#f3ead8" stroke="#7d643c" strokeWidth="1" />
      <circle cx="20" cy="20" r="16.4" fill="none" stroke="#b58e54" strokeWidth="0.7" strokeDasharray="1.2 1.6" />
      {petals.map((angle, i) => (
        <circle
          key={angle}
          cx={20 + 16.4 * Math.sin((angle * Math.PI) / 180)}
          cy={20 - 16.4 * Math.cos((angle * Math.PI) / 180)}
          r={i % 2 ? 1.35 : 1.6}
          fill={i % 2 ? "#e3e9d8" : "#f4e1dc"}
          stroke={i % 2 ? "#4e6b44" : "#b87c6e"}
          strokeWidth="0.6"
        />
      ))}
      <circle cx="20" cy="20" r="13" fill="#faf4e6" stroke="#b58e54" strokeWidth="0.8" />
      <g transform="translate(9.5 9.5) scale(0.328)">
        <path fill="#15202B" d="M12 8h32v4h-28v12h-4zM48 40h4v16h-32v-4h28z" />
        <path fill="#A44908" d="M4 36h4v8h-4zM12 36h16v-16h24v8h-16v16h-24zM56 20h4v8h-4z" />
      </g>
    </svg>
  );
}

/**
 * Architectural crest for a lead plate: the plate's top rule rises into a shallow ivory arch (the painting's halo
 * arch), with a gilt inner arch that meets the plate's inset rule, two whiplash tendrils with sage buds, and a
 * copper-seeded rosette at the apex. It stands 19px (23px from 640px up) above the plate and dips 5px inside it: give the plate `mt-3` and
 * keep its content >= 17px below the top rule. The plate must be `relative`. Only the arch stretches; the crest keeps
 * its proportions.
 */
export function ArchCrest() {
  return (
    <div aria-hidden className="pointer-events-none absolute -top-[20.5px] left-1/2 h-[30px] w-[240px] -translate-x-1/2 sm:w-[520px]">
      <svg viewBox="0 0 420 30" preserveAspectRatio="none" fill="none" className="absolute inset-0 size-full overflow-visible">
        <path d="M0 21.5 L0 20 C100 20 135 6 210 6 C285 6 320 20 420 20 L420 21.5 Z" fill="#faf4e6" />
        <path d="M0 20 C100 20 135 6 210 6 C285 6 320 20 420 20" stroke="#7d643c" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <path d="M46 25 C140 25 160 11 210 11 C260 11 280 25 374 25" stroke="#b58e54" strokeOpacity="0.8" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      {/* Gilt rivets where the arch springs from the straight rule. */}
      <span className="absolute top-[17px] -left-[3px] size-[6px] rounded-full border border-line-strong bg-gilt" />
      <span className="absolute top-[17px] -right-[3px] size-[6px] rounded-full border border-line-strong bg-gilt" />
      <svg viewBox="0 0 120 30" width="120" height="30" fill="none" className="absolute top-0 left-1/2 origin-[50%_20px] -translate-x-1/2 sm:scale-125">
        <path d="M52 10.5 C44 7 38 15 30 13.5 C24 12.4 22 17 26 18.4" stroke="#b58e54" strokeWidth="1" />
        <path d="M68 10.5 C76 7 82 15 90 13.5 C96 12.4 98 17 94 18.4" stroke="#b58e54" strokeWidth="1" />
        <path d="M40 12.2 C36.5 9 32 8.8 29 10.6 C32.5 13.4 36.5 13.8 40 12.2 Z" fill="#e3e9d8" stroke="#4e6b44" strokeWidth="0.8" />
        <path d="M80 12.2 C83.5 9 88 8.8 91 10.6 C87.5 13.4 83.5 13.8 80 12.2 Z" fill="#e3e9d8" stroke="#4e6b44" strokeWidth="0.8" />
        <circle cx="60" cy="8.5" r="6.5" fill="#f3ead8" stroke="#7d643c" strokeWidth="1" />
        <circle cx="60" cy="8.5" r="4.3" stroke="#b58e54" strokeWidth="0.7" strokeDasharray="1.1 1.3" />
        {[0, 90, 180, 270].map((angle) => (
          <circle
            key={angle}
            cx={60 + 4.3 * Math.sin((angle * Math.PI) / 180)}
            cy={8.5 - 4.3 * Math.cos((angle * Math.PI) / 180)}
            r="0.95"
            fill="#f4e1dc"
            stroke="#8f3b36"
            strokeWidth="0.5"
          />
        ))}
        <circle cx="60" cy="8.5" r="1.9" fill="#7a421a" />
      </svg>
    </div>
  );
}

/**
 * The ledger's crown: a restrained sibling of `ArchCrest` for long tables. A low ivory arch lifts the plate's top
 * rule 10px, a gilt inner arch meets the plate's inset rule, and a small copper-seeded rosette sits at the apex with
 * two lily buds. It stands 14px above the plate and dips only to the 4px inset rule: give the plate `mt-4` and
 * `pt-6`, which leaves 20px between the crown and the first row.
 */
export function LedgerCrest() {
  return (
    <div aria-hidden className="pointer-events-none absolute -top-[14.5px] left-1/2 h-[24px] w-[220px] -translate-x-1/2 sm:w-[340px]">
      <svg viewBox="0 0 340 24" preserveAspectRatio="none" fill="none" className="absolute inset-0 size-full overflow-visible">
        <path d="M0 15.5 L0 14 C90 14 125 4 170 4 C215 4 250 14 340 14 L340 15.5 Z" fill="#faf4e6" />
        <path d="M0 14 C90 14 125 4 170 4 C215 4 250 14 340 14" stroke="#7d643c" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <path d="M38 18.5 C115 18.5 135 8.5 170 8.5 C205 8.5 225 18.5 302 18.5" stroke="#b58e54" strokeOpacity="0.8" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="absolute top-[11.5px] -left-[3px] size-[6px] rounded-full border border-line-strong bg-gilt" />
      <span className="absolute top-[11.5px] -right-[3px] size-[6px] rounded-full border border-line-strong bg-gilt" />
      <svg viewBox="0 0 64 16" width="64" height="16" fill="none" className="absolute -top-[4px] left-1/2 -translate-x-1/2">
        <path d="M24.5 8.4 C21 5.8 17 5.8 14.5 7.4 C17.4 9.8 21 10 24.5 8.4 Z" fill="#e3e9d8" stroke="#4e6b44" strokeWidth="0.8" />
        <path d="M39.5 8.4 C43 5.8 47 5.8 49.5 7.4 C46.6 9.8 43 10 39.5 8.4 Z" fill="#e3e9d8" stroke="#4e6b44" strokeWidth="0.8" />
        <circle cx="32" cy="8" r="6" fill="#f3ead8" stroke="#7d643c" strokeWidth="1" />
        <circle cx="32" cy="8" r="3.9" stroke="#b58e54" strokeWidth="0.7" strokeDasharray="1.1 1.3" />
        <circle cx="32" cy="8" r="1.7" fill="#7a421a" />
      </svg>
    </div>
  );
}

/** Gilt hairline with a sage lily bud and a copper seed at its centre: the pause between major page blocks. */
export function FleuronDivider({ className }: { className?: string }) {
  return (
    <div aria-hidden className={clsx("flex items-center gap-2", className)}>
      <span className="h-px flex-1 bg-gilt" />
      <svg viewBox="0 0 52 14" width="52" height="14" fill="none" className="shrink-0">
        <path d="M2 7 C9 2, 17 2, 26 7 C17 12, 9 12, 2 7 Z" fill="#e3e9d8" stroke="#4d4330" strokeWidth="1" />
        <path d="M26 7 C35 2, 43 2, 50 7 C43 12, 35 12, 26 7 Z" fill="#e3e9d8" stroke="#4d4330" strokeWidth="1" />
        <circle cx="26" cy="7" r="2.6" fill="#7a421a" />
      </svg>
      <span className="h-px flex-1 bg-gilt" />
    </div>
  );
}

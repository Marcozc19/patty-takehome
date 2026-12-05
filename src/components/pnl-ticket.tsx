import type { Pnl } from "@/server/data/pnl";
import { money, pct, delta } from "@/lib/format";
import { Delta } from "./platform";

export const SEGMENTS = [
  { key: "foodCost", label: "Food & packaging", note: "Purchases received", color: "#6f8f82" },
  { key: "labor", label: "Labor", note: "Hourly shifts", color: "#3f5c52" },
  { key: "delivery", label: "Delivery fees", note: "25% of DoorDash + Uber Eats", color: "#a3b3ac" },
  { key: "opex", label: "Operating", note: "Rent, utilities, mgmt, other", color: "#c9d3ce" },
] as const;

/**
 * The P&L "ticket": Revenue → each cost → Net, as one proportional strip plus a
 * receipt-style breakdown. Used on both corporate (brand) and GM (one store) dashboards.
 */
export function PnlTicket({ current, previous, title }: { current: Pnl; previous: Pnl; title: string }) {
  const rev = current.revenue || 1;
  const netPositive = current.net > 0;
  return (
    <div className="ticket px-6 pt-7 pb-8 md:px-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <p className="text-[13px] text-ink-3">vs. previous 4 weeks</p>
      </div>

      {/* proportional strip */}
      <div className="mt-5 flex h-9 w-full overflow-hidden rounded-[3px]" role="img"
        aria-label={`Of ${money(current.revenue)} revenue: ${SEGMENTS.map((s) => `${s.label} ${pct((100 * current[s.key]) / rev)}`).join(", ")}, net ${pct(current.netMargin)}`}>
        {SEGMENTS.map((s, i) => (
          <div key={s.key} className="bar-grow h-full" style={{ width: `${(100 * current[s.key]) / rev}%`, background: s.color, animationDelay: `${i * 70}ms` }} />
        ))}
        {netPositive && <div className="bar-grow h-full" style={{ width: `${current.netMargin}%`, background: "var(--brand)", animationDelay: "280ms" }} />}
      </div>

      {/* receipt lines */}
      <div className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-[1.3fr_repeat(4,1fr)_1.3fr]">
        <Line label="Revenue" note={`${current.orders.toLocaleString()} orders, ${money(current.avgTicket, { exact: true })} avg check`}
          amount={money(current.revenue)} change={<Delta value={delta(current.revenue, previous.revenue)} />} big />
        {SEGMENTS.map((s) => {
          const share = (100 * current[s.key]) / rev;
          const prevShare = previous.revenue ? (100 * previous[s.key]) / previous.revenue : share;
          return (
            <Line key={s.key} label={s.label} note={s.note} swatch={s.color} sign="−"
              amount={money(current[s.key])} share={pct(share)}
              change={<Delta value={share - prevShare} invert suffix=" pts" />} />
          );
        })}
        <Line label="Net" note={`${pct(current.netMargin)} margin`} swatch="var(--brand)" sign="="
          amount={money(current.net)} change={<Delta value={current.netMargin - previous.netMargin} suffix=" pts" />} big
          tone={netPositive ? undefined : "neg"} />
      </div>
    </div>
  );
}

function Line({ label, note, amount, share, change, swatch, sign, big, tone }: {
  label: string; note: string; amount: string; share?: string; change: React.ReactNode;
  swatch?: string; sign?: string; big?: boolean; tone?: "neg";
}) {
  return (
    <div className={big ? "md:border-x md:border-dashed md:border-border md:px-5 first:md:border-l-0 first:md:pl-0 last:md:border-r-0 last:md:pr-0" : ""}>
      <div className="flex items-center gap-1.5 text-[13px] text-ink-2">
        {swatch && <span className="size-2.5 rounded-[2px]" style={{ background: swatch }} aria-hidden />}
        {label}
      </div>
      <div className={`num mt-1 font-semibold tracking-[-0.01em] ${big ? "text-[26px]" : "text-[19px]"} ${tone === "neg" ? "text-destructive" : ""}`}>
        {sign && <span className="mr-1 font-normal text-ink-3">{sign}</span>}{amount}
      </div>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
        {share && <span className="num text-ink-2">{share}</span>}
        {change}
      </div>
      <div className="mt-1 text-[12px] leading-snug text-ink-3">{note}</div>
    </div>
  );
}

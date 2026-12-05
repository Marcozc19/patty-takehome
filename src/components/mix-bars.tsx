import { money, pct } from "@/lib/format";

export function MixBars({ rows, labels }: { rows: { name: string; value: number; pct: number }[]; labels: Record<string, string> }) {
  return (
    <ul className="space-y-3 px-5 py-4">
      {rows.map((r) => (
        <li key={r.name}>
          <div className="flex items-baseline justify-between text-[13px]">
            <span>{labels[r.name] ?? r.name}</span>
            <span className="num text-ink-2">{money(r.value, { compact: true })} <span className="text-ink-3">({pct(r.pct, 0)})</span></span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-rule-soft">
            <div className="h-full rounded-full bg-brand" style={{ width: `${r.pct}%`, opacity: 0.85 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

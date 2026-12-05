"use client";

import { Bar, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from "@/components/ui/chart";

const LOC_COLORS = ["#2f6f5e", "#b45309", "#4f5bd5", "#a8327e", "#0e7490", "#7c5c2e"];

type Week = { label: string; revenue: number; food: number; labor: number; other: number; net: number };

const pnlConfig = {
  food: { label: "Food & packaging", color: "var(--chart-1)" },
  labor: { label: "Labor", color: "var(--chart-2)" },
  other: { label: "Delivery + operating", color: "var(--chart-4)" },
  net: { label: "Net", color: "var(--brand)" }, // tenant color, resolved where the chart renders
  revenue: { label: "Revenue", color: "var(--foreground)" },
} satisfies ChartConfig;

function row(config: ChartConfig, format: (v: number) => string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, react/display-name
  return (value: any, name: any, item: any) => (
    <div className="flex w-full items-center gap-2">
      <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: item.color ?? item.payload?.fill }} />
      <span className="flex-1 text-muted-foreground">{config[String(name)]?.label ?? String(name)}</span>
      <span className="font-medium text-foreground tabular-nums">{format(Number(value))}</span>
    </div>
  );
}

export function WeeklyPnlChart({ data }: { data: Week[] }) {
  return (
    <ChartContainer config={pnlConfig} className="aspect-auto h-[280px] w-full px-2 pt-4 pb-2">
      <ComposedChart data={data} margin={{ left: 8, right: 16, top: 4 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
        <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={(v) => `$${Math.round(v / 1000)}k`} />
        <ChartTooltip content={<ChartTooltipContent formatter={row(pnlConfig, (v) => `$${v.toLocaleString()}`)} />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="food" stackId="c" fill="var(--color-food)" />
        <Bar dataKey="labor" stackId="c" fill="var(--color-labor)" />
        <Bar dataKey="other" stackId="c" fill="var(--color-other)" />
        <Bar dataKey="net" stackId="c" fill="var(--color-net)" radius={[2, 2, 0, 0]} />
        <Line dataKey="revenue" stroke="var(--color-revenue)" strokeWidth={1.5} dot={false} type="monotone" />
      </ComposedChart>
    </ChartContainer>
  );
}

/** One line per location. Names are mapped to CSS-safe keys for the shadcn chart config. */
export function MultiLineChart({ data, series, unit, domain, target }: {
  data: Record<string, string | number | null>[]; series: string[]; unit: "%" | "★"; domain?: [number, number]; target?: number;
}) {
  const keys = series.map((_, i) => `s${i}`);
  const config = Object.fromEntries(series.map((name, i) => [keys[i], { label: name, color: LOC_COLORS[i % LOC_COLORS.length] }])) satisfies ChartConfig;
  const rows = data.map((d) => ({ label: d.label, ...Object.fromEntries(series.map((name, i) => [keys[i], d[name]])) }));
  const fmt = (v: number) => (unit === "%" ? `${v}%` : `${v.toFixed(2)} ★`);
  return (
    <ChartContainer config={config} className="aspect-auto h-[260px] w-full px-2 pt-4 pb-2">
      <LineChart data={rows} margin={{ left: 8, right: 16, top: 4 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
        <YAxis tickLine={false} axisLine={false} width={40} domain={domain ?? ["auto", "auto"]}
          tickFormatter={(v) => (unit === "%" ? `${v}%` : Number(v).toFixed(1))} />
        <ChartTooltip content={<ChartTooltipContent formatter={row(config, fmt)} />} />
        <ChartLegend content={<ChartLegendContent />} />
        {target !== undefined && (
          <ReferenceLine y={target} stroke="var(--ink-3)" strokeDasharray="4 4"
            label={{ value: "Target", fontSize: 11, fill: "var(--ink-3)", position: "insideTopRight" }} />
        )}
        {keys.map((k) => (
          <Line key={k} dataKey={k} stroke={`var(--color-${k})`} strokeWidth={2} dot={false} type="monotone" connectNulls />
        ))}
      </LineChart>
    </ChartContainer>
  );
}

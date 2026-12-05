/**
 * Platform-level building blocks composed from shadcn/ui primitives.
 * (Mini apps will get the same shadcn components + these helpers.)
 */
import Link from "next/link";
import { LinkSpinner } from "./pending";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export function PageHeader({ title, scope, period, actions }: { title: string; scope: string; period?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pb-6">
      <div>
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
        <p className="mt-1 text-sm text-ink-2">
          {scope}
          {period && <span className="text-ink-3"> — {period}</span>}
        </p>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A titled card whose body is flush (tables, lists, charts manage their own padding). */
export function Section({ title, description, children, aside, className }: {
  title: string; description?: string; children: ReactNode; aside?: ReactNode; className?: string;
}) {
  return (
    <Card className={cn("gap-0 py-0 shadow-none", className)}>
      <CardHeader className="border-b border-rule-soft px-5 py-3.5 [.border-b]:pb-3.5">
        <CardTitle className="text-[15px]">{title}</CardTitle>
        {description && <CardDescription className="text-[13px]">{description}</CardDescription>}
        {aside && <CardAction className="self-center">{aside}</CardAction>}
      </CardHeader>
      <CardContent className="px-0">{children}</CardContent>
    </Card>
  );
}

export function Delta({ value, invert = false, suffix = "%", digits = 1, className }: {
  value: number; invert?: boolean; suffix?: string; digits?: number; className?: string;
}) {
  if (!Number.isFinite(value) || Math.abs(value) < 0.05) return <span className={cn("num text-ink-3", className)}>±0{suffix}</span>;
  const good = invert ? value < 0 : value > 0;
  return (
    <span className={cn("num", good ? "text-positive" : "text-destructive", className)}>
      {value > 0 ? "▲" : "▼"} {Math.abs(value).toFixed(digits)}{suffix}
    </span>
  );
}

const FLAG_TONES = {
  neg: "border-transparent bg-[#fde8e6] text-destructive",
  warn: "border-transparent bg-[#fdf0dc] text-warning",
  pos: "border-transparent bg-[#e3f2ea] text-positive",
  muted: "border-transparent bg-secondary text-ink-2",
} as const;

/** Status badge (shadcn Badge with semantic tones). */
export function Flag({ tone, children }: { tone: keyof typeof FLAG_TONES; children: ReactNode }) {
  return <Badge variant="outline" className={cn("rounded px-1.5 font-medium", FLAG_TONES[tone])}>{children}</Badge>;
}

export function Stars({ value, size = "sm" }: { value: number; size?: "sm" | "md" }) {
  return (
    <span className={cn("inline-flex gap-px", size === "md" ? "text-base" : "text-[13px]")} aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={i <= Math.round(value) ? "text-brand" : "text-border"}>★</span>
      ))}
    </span>
  );
}

/** URL-driven filter chip (a shadcn Button rendered as a link). */
export function FilterLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Button asChild size="sm" variant={active ? "default" : "ghost"} className="h-7 px-2.5 text-[13px] font-normal">
      <Link href={href} aria-current={active ? "true" : undefined}>{children}<LinkSpinner /></Link>
    </Button>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="px-5 py-6 text-sm text-ink-3">{children}</p>;
}

/** Shared spacing for shadcn Table cells across the platform. */
export const th = "h-auto px-4 py-2.5 text-xs font-medium text-ink-3";
export const td = "px-4 py-2.5 text-[13.5px]";

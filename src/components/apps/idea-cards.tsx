"use client";

import { Award, ClipboardCheck, MapPinned, TrendingUp, type LucideIcon } from "lucide-react";

type Idea = { icon: LucideIcon; title: string; blurb: string; tags: string[]; prompt: string };

const IDEAS: Idea[] = [
  {
    icon: MapPinned,
    title: "Competitor research",
    blurb: "Nearby competitors on a map, with menus and prices next to yours.",
    tags: ["Explorer", "Map", "Google Places"],
    prompt: "Competitor research: show competitors near a location on a map and compare their menus and prices to ours.",
  },
  {
    icon: Award,
    title: "GM bonus calculator",
    blurb: "Bonuses from 5-star reviews, sent to corporate for approval.",
    tags: ["Calculator", "Reviews", "Approval"],
    prompt: "A GM bonus calculator based on 5-star reviews, with corporate approval.",
  },
  {
    icon: ClipboardCheck,
    title: "Daily prep checklist",
    blurb: "GMs fill it in each morning, corporate reviews every store.",
    tags: ["Tracker", "Menu and recipes"],
    prompt: "A daily prep checklist GMs fill in and corporate can review.",
  },
  {
    icon: TrendingUp,
    title: "Ingredient price changes",
    blurb: "Purchase prices over the last 8 weeks, with increases flagged.",
    tags: ["Report", "Purchases", "Chart"],
    prompt: "Ingredient price changes: purchase prices by item over the last 8 weeks, flagging items that went up.",
  },
];

/** Click an idea to put its prompt in the prompt box. */
export function IdeaCards({ target }: { target: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {IDEAS.map(({ icon: Icon, title, blurb, tags, prompt }) => (
        <button key={title} type="button"
          className="flex flex-col items-start gap-2 cursor-pointer rounded-xl border border-border bg-card p-4 text-left transition-all hover:border-brand focus-visible:border-brand focus-visible:outline-none active:scale-[0.98] active:border-brand active:bg-brand/5"
          onClick={() => { const el = document.getElementById(target) as HTMLTextAreaElement | null; if (el) { el.value = prompt; el.focus(); } }}>
          <span className="flex items-center gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand" aria-hidden><Icon size={17} strokeWidth={1.75} /></span>
            <span className="text-[14px] font-medium">{title}</span>
          </span>
          <span className="text-[13px] leading-snug text-ink-2">{blurb}</span>
          <span className="flex flex-wrap gap-1.5">
            {tags.map((t) => <span key={t} className="rounded-full bg-muted px-2 py-0.5 text-[11.5px] text-ink-2">{t}</span>)}
          </span>
        </button>
      ))}
    </div>
  );
}

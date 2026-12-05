"use client";

const EXAMPLES = [
  "Competitor research: show competitors near a location on a map and compare their menus and prices to ours.",
  "A GM bonus calculator based on 5-star reviews, with corporate approval.",
  "A daily prep checklist GMs fill in and corporate can review.",
  "Labor % by day for the last 4 weeks, flagging days over target.",
];

/** Click an example to put it in the prompt box. */
export function ExampleChips({ target }: { target: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {EXAMPLES.map((e) => (
        <button key={e} type="button" className="rounded-full border border-border bg-background px-3 py-1 text-left text-[12.5px] text-ink-2 hover:border-brand hover:text-foreground"
          onClick={() => { const el = document.getElementById(target) as HTMLTextAreaElement | null; if (el) { el.value = e; el.focus(); } }}>
          {e.length > 70 ? e.slice(0, 68) + "…" : e}
        </button>
      ))}
    </div>
  );
}

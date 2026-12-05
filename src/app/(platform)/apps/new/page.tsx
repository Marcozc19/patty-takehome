import { redirect } from "next/navigation";
import { Database, PencilLine, Plug, ShieldCheck, Sparkles, Users } from "lucide-react";
import { getCtx } from "@/server/context";
import { createAppAction } from "@/server/apps/actions";
import { Textarea } from "@/components/ui/textarea";
import { SubmitButton } from "@/components/pending";
import { IdeaCards } from "@/components/apps/idea-cards";

const STEPS = [
  { title: "Describe it", body: "Plain words, and who it's for." },
  { title: "Approve the plan", body: "See the data, roles and connections first." },
  { title: "Preview and refine", body: "Try it, then ask for changes." },
];

const CAPABILITIES = [
  { icon: Database, title: "Use your data.", body: "Menu and recipes, purchases, reviews and ratings." },
  { icon: Users, title: "Show each role its own view.", body: "Corporate sees every location, store managers see theirs." },
  { icon: PencilLine, title: "Collect and keep records.", body: "Checklists, submissions, approvals." },
  { icon: Plug, title: "Reach outside.", body: "Maps, connected services like Google Places, and AI-written summaries." },
];

export default async function NewAppPage() {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") redirect("/apps/request");
  return (
    <div className="mx-auto max-w-[720px] pt-4 pb-10 md:pt-10">
      <header className="pb-6 text-center">
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">What do you want to build?</h1>
        <p className="mx-auto mt-2 max-w-[520px] text-sm leading-relaxed text-ink-2">
          A mini app is a small tool in your sidebar, built on your {ctx.tenant.name} data, with its own view for corporate and for each store.
        </p>
      </header>

      <form action={createAppAction} className="rounded-xl border border-border bg-card p-3 transition-colors focus-within:border-brand">
        <label htmlFor="prompt" className="sr-only">What should it do, and who is it for?</label>
        <Textarea id="prompt" name="prompt" rows={3} required autoFocus
          className="min-h-[88px] resize-none border-0 bg-transparent px-2 py-1.5 text-[15px] shadow-none focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent"
          placeholder="Show our GMs the competitors around their store on a map and compare menus and prices to ours" />
        <div className="flex flex-wrap items-center justify-between gap-3 px-2 pt-1 pb-0.5">
          <span className="flex items-center gap-1.5 text-xs text-ink-3"><ShieldCheck size={14} strokeWidth={1.75} aria-hidden /> Nothing is built until you approve the plan.</span>
          <SubmitButton className="bg-brand text-white hover:bg-brand/90" pendingLabel="Opening the builder…"><Sparkles size={16} /> Draft a plan</SubmitButton>
        </div>
      </form>

      <ol className="grid gap-4 px-1 pt-5 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex items-start gap-2.5">
            <span className="num grid size-5 shrink-0 place-items-center rounded-full bg-muted text-[11.5px] font-medium text-ink-2" aria-hidden>{i + 1}</span>
            <span className="text-[13px] leading-snug">
              <span className="block font-medium">{s.title}</span>
              <span className="text-ink-2">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>

      <section className="pt-9">
        <h2 className="pb-3 text-xs font-medium text-ink-3">Start from an idea</h2>
        <IdeaCards target="prompt" />
      </section>

      <section className="pt-9">
        <h2 className="pb-3 text-xs font-medium text-ink-3">What a mini app can do</h2>
        <ul className="divide-y divide-border rounded-xl border border-border bg-card px-4">
          {CAPABILITIES.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex items-start gap-3 py-3 text-[13px] leading-snug">
              <Icon size={17} strokeWidth={1.75} className="mt-px shrink-0 text-ink-2" aria-hidden />
              <span><span className="font-medium">{title}</span> <span className="text-ink-2">{body}</span></span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

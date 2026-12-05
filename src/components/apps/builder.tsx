"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUp, Check, CircleAlert, ExternalLink, Loader2, RotateCw, Rocket, Wrench, Eye, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import type { Manifest } from "@/server/apps/manifest";
import { opensDirect } from "@/server/apps/manifest";
import type { UiEvent } from "@/server/agent/session";
import { clearTestDataAction, previewTokenAction, publishAction, saveSettingsAction, unpublishAction, type Audience } from "@/server/apps/actions";
import { encodeInputs } from "@/lib/inputs-codec";
import { AppFrame } from "@/components/app-frame";
import { AppIcon } from "@/components/app-icon";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PlanCard } from "./plan-card";
import { ConnectCard } from "./connect-card";
import { TicketCard } from "./ticket-card";
import { DeleteAppButton } from "./delete-app-button";
import { InputForm, type Loc } from "./input-form";
import { LinkSpinner } from "@/components/pending";

type AppInfo = {
  id: number; name: string; summary: string; icon: string; status: string; draftVersionId: number | null; publishedVersionId: number | null;
  audiences: { role: "corporate" | "gm" | "agm" | "kitchen_manager"; locationId: number | null }[]; versions: { id: number; number: number; createdAt: string }[];
};
type Conn = { provider: string; label: string; connected: boolean; last4: string | null; managedAvailable: boolean };
type U = { id: number; name: string; title: string; role: string };
type Action = { kind: "message" | "revise_plan" | "answer"; text: string } | { kind: "approve_plan" } | { kind: "continue" } | { kind: "preview_error"; message: string };

/**
 * The builder: chat with the agent on the left (plan card, questions, connect cards, steps), live preview on the right.
 * Chat actions POST to /api/apps/[id]/agent and read back a Server-Sent Events stream.
 */
export function Builder(props: {
  app: AppInfo; sessionState: string; events: UiEvent[]; autoStart: string | null;
  preview: { versionId: number; token: string } | null; manifest: Manifest | null; inputDefaults: Record<string, unknown>;
  settingsValues: Record<string, unknown>; settingsOverrides: Record<string, Record<string, unknown>>; connections: Conn[]; users: U[]; me: number; locations: Loc[]; dataThrough: string; aiReady: boolean;
}) {
  const router = useRouter();
  const [events, setEvents] = useState<UiEvent[]>(props.events);
  const [streaming, setStreaming] = useState("");
  const [busy, setBusy] = useState(false);
  // What the builder is doing right now (shown while busy), when this run started, and when the server was last heard from.
  const [activity, setActivity] = useState("Connecting to the builder");
  const [startedAt, setStartedAt] = useState(0);
  const lastHeard = useRef(0);
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState(props.preview);
  const [viewAs, setViewAs] = useState<number>(props.me);
  const [inputs, setInputs] = useState<string | undefined>(props.manifest?.inputs.length ? encodeInputs(props.inputDefaults) : undefined);
  const [tab, setTab] = useState<"preview" | "settings">("preview");
  const [publishOpen, setPublishOpen] = useState(false);
  // The side panel (preview + settings) stays out of the way until there is a built app to look at; the builder can close it any time.
  const [panelOpen, setPanelOpen] = useState(Boolean(props.preview));
  const [connected, setConnected] = useState<Record<string, boolean>>(Object.fromEntries(props.connections.map((c) => [c.provider, c.connected])));
  const freshBuild = useRef(false);
  const started = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);

  // Server data wins when we're idle (after router.refresh()).
  // An error that only this page knows about (the request never reached the builder) has no saved event: keep showing it.
  // Right after a run the server data is briefly older than what was streamed in: keep the newer list until it catches up.
  useEffect(() => {
    if (busy) return;
    setEvents((prev) => {
      const newest = (list: UiEvent[]) => list.reduce((m, e) => Math.max(m, e.id), 0);
      if (newest(props.events) < newest(prev)) return prev;
      return [...props.events, ...prev.filter((e) => e.id < 0 && e.type === "error").slice(-1)];
    });
  }, [props.events, busy]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [events.length, streaming]);

  const refreshToken = useCallback(async (versionId: number, as = viewAs) => {
    const token = await previewTokenAction(props.app.id, versionId, as === props.me ? undefined : as);
    setPreview({ versionId, token });
  }, [props.app.id, props.me, viewAs]);

  /** One request to the agent. Returns how it ended: finished, asked to be resumed, cut off mid-stream, or refused because another request holds the session. */
  const sendOnce = useCallback(async (action: Action): Promise<"done" | "resume" | "cut" | "locked" | "failed"> => {
    let end: "done" | "resume" | "cut" | "locked" = "cut";
    let res: Response;
    setActivity("Connecting to the builder"); lastHeard.current = Date.now();
    try {
      res = await fetch(`/api/apps/${props.app.id}/agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action) });
      if (!res.ok || !res.body) throw new Error(res.status >= 500 ? "" : (await res.text()).slice(0, 200));
    } catch (err) {
      setEvents((list) => [...list, { id: -Date.now(), seq: 0, type: "error", payload: { message: `Couldn't reach the builder. ${(err as Error).message ?? ""}`.trim() + " Press Continue to try again." }, createdAt: new Date().toISOString() }]);
      return "failed";
    }
    setActivity("Thinking"); lastHeard.current = Date.now();
    try {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        lastHeard.current = Date.now(); // any bytes count, including the server's heartbeat
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!chunk.startsWith("data: ")) continue;
          const e = JSON.parse(chunk.slice(6)) as { type: string; id?: number; payload: Record<string, unknown> };
          if (e.type === "status") setActivity(String(e.payload.label));
          else if (e.type === "text_delta") { setStreaming((s) => s + String(e.payload.delta)); setActivity("Writing a reply"); }
          else if (e.type === "text_reset") setStreaming("");
          else if (e.type === "done") end = e.payload.locked ? "locked" : e.payload.resume ? "resume" : "done";
          else if (e.id) {
            if (e.type === "assistant_text") setStreaming("");
            setEvents((list) => [...list, { id: e.id!, seq: list.length + 1, type: e.type, payload: e.payload, createdAt: new Date().toISOString() }]);
            if (e.type === "preview") { freshBuild.current = true; setPanelOpen(true); setTab("preview"); setViewAs(props.me); await refreshToken(Number(e.payload.versionId), props.me); }
          } else if (e.type === "error") {
            setEvents((list) => [...list, { id: -Date.now(), seq: 0, type: "error", payload: e.payload, createdAt: new Date().toISOString() }]);
          }
        }
      }
    } catch {
      // The stream broke mid-run (the server function hit its time limit, or the network dropped). The session is saved before every step, so we can carry on.
      end = "cut";
    }
    setStreaming("");
    return end;
  }, [props.app.id, props.me, refreshToken]);

  /**
   * Send an action and keep the build going across requests: the server works in time-limited requests and asks to be
   * resumed, and a request that is cut off is picked up from its last saved step. The builder sees one continuous build.
   */
  const send = useCallback(async (action: Action) => {
    setBusy(true); setStreaming(""); setStartedAt(Date.now());
    setEvents((list) => list.filter((e) => e.id >= 0)); // a new attempt clears the last local error
    try {
      let next: Action | null = action;
      for (let auto = 0; next; auto++) {
        const end = await sendOnce(next);
        next = null;
        if (end === "done" || end === "failed") break;
        if (end === "locked" && auto === 0) {
          // Not a resume: another tab or person is running the builder on this app right now.
          setEvents((list) => [...list, { id: -Date.now(), seq: 0, type: "error", payload: { message: "The builder is already working on this app. Wait for it to finish." }, createdAt: new Date().toISOString() }]);
          break;
        }
        if (auto >= 10) {
          setEvents((list) => [...list, { id: -Date.now(), seq: 0, type: "error", payload: { message: "The build keeps getting interrupted. Press Continue to pick it up again." }, createdAt: new Date().toISOString() }]);
          break;
        }
        // A cut-off request may still hold the session for a moment; a refused one certainly does.
        setActivity(end === "resume" ? "Carrying on with the build" : "Reconnecting to the builder");
        if (end !== "resume") await new Promise((r) => setTimeout(r, end === "locked" ? 5000 : 2000));
        next = { kind: "continue" };
      }
    } finally {
      setBusy(false); setStreaming("");
      router.refresh();
    }
  }, [sendOnce, router]);

  useEffect(() => {
    if (props.autoStart && !started.current) { started.current = true; router.replace(`/apps/${props.app.id}/build`); void send({ kind: "message", text: props.autoStart }); }
  }, [props.autoStart, props.app.id, router, send]);

  const lastPlan = [...events].reverse().find((e) => e.type === "plan");
  const waitingAsk = [...events].reverse().find((e) => e.type === "ask" && e.payload.status === "pending");
  const planPending = lastPlan?.payload.status === "pending";
  const manifest = props.manifest;
  // A build that was left mid-way (tab closed, request cut off): offer to pick it up.
  const interrupted = props.sessionState === "building" && !planPending && !waitingAsk;

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    void send({ kind: planPending ? "revise_plan" : waitingAsk ? "answer" : "message", text });
  }

  const showPanel = panelOpen && Boolean(preview);
  const live = props.app.status === "published";
  const unpublished = live && props.app.draftVersionId !== props.app.publishedVersionId;

  return (
    <div className="-mx-5 -my-7 flex h-screen flex-col md:-mx-10">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3 md:px-6">
        <span className="grid size-8 place-items-center rounded-md bg-brand/12 text-brand"><AppIcon name={manifest?.icon ?? props.app.icon} size={17} /></span>
        <div className="min-w-0">
          <h1 className="truncate text-[16px] font-semibold">{manifest?.name ?? props.app.name}</h1>
          <p className="text-xs text-ink-3">{live ? (unpublished ? "Published · you have unpublished changes" : "Published") : "Draft · only you can see it"}</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {preview && (
            <Button size="sm" variant="outline" aria-pressed={panelOpen} onClick={() => setPanelOpen((o) => !o)}>
              {panelOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />} {panelOpen ? "Hide preview" : "Show preview"}
            </Button>
          )}
          {!busy && <DeleteAppButton variant="text" appId={props.app.id} name={manifest?.name ?? props.app.name} published={live} redirectTo="/apps" />}
          {live && <Button asChild size="sm" variant="ghost"><Link href={`/apps/${props.app.id}`}><ExternalLink size={14} /> Open app<LinkSpinner /></Link></Button>}
          <Button size="sm" className="bg-brand text-white hover:bg-brand/90" disabled={!preview || busy} onClick={() => setPublishOpen(true)}>
            <Rocket size={14} /> {live ? (unpublished ? "Publish changes" : "Sharing") : "Publish"}
          </Button>
        </div>
      </header>

      <div className={`grid min-h-0 flex-1 ${showPanel ? "lg:grid-cols-[minmax(360px,440px)_1fr]" : ""}`}>
        {/* Chat: a narrow column beside the preview, or a centered reading column when the panel is closed */}
        <section className={`flex min-h-0 flex-col bg-background ${showPanel ? "border-r border-border" : ""}`}>
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4">
           <div className={`space-y-3 ${showPanel ? "" : "mx-auto w-full max-w-[760px]"}`}>
            {!props.aiReady && <Notice tone="warn">The builder needs an OpenAI key: add OPENAI_API_KEY to .env and restart the server.</Notice>}
            {events.length === 0 && !busy && (
              <p className="text-[13.5px] text-ink-2">Tell me what this app should do. I&apos;ll show you a short plan before building anything.</p>
            )}
            {events.map((e) => (
              <EventView key={e.id} e={e} appId={props.app.id} busy={busy} connected={connected} conns={props.connections}
                onApprove={() => send({ kind: "approve_plan" })}
                onRevise={(text) => send({ kind: "revise_plan", text })}
                onAnswer={(text) => send({ kind: "answer", text })}
                onConnected={(p) => { setConnected((c) => ({ ...c, [p]: true })); if (preview) void refreshToken(preview.versionId); }} />
            ))}
            {streaming && <Bubble who="agent">{streaming}</Bubble>}
            {busy && <Activity label={activity} startedAt={startedAt} lastHeard={lastHeard} />}
            {!busy && events.length > 0 && ((["error", "notice"].includes(events[events.length - 1].type) && !/^(Published|Waiting)/.test(String(events[events.length - 1].payload.text ?? ""))) || interrupted) && (
              <Button size="sm" variant="outline" onClick={() => send({ kind: "continue" })}><RotateCw size={14} /> Continue</Button>
            )}
            <div ref={bottom} />
           </div>
          </div>
          <form onSubmit={submit} className="border-t border-border p-3">
            <div className={`flex items-end gap-2 rounded-lg border border-border bg-card p-2 focus-within:border-brand ${showPanel ? "" : "mx-auto w-full max-w-[760px]"}`}>
              <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
                placeholder={planPending ? "Ask for changes to the plan…" : waitingAsk ? "Type your answer…" : "Ask for a change…"}
                className="min-h-0 flex-1 resize-none border-0 bg-transparent p-1 shadow-none focus-visible:ring-0" aria-label="Message the builder" />
              <Button type="submit" size="icon" disabled={busy || !draft.trim()} aria-label="Send" className="bg-brand text-white hover:bg-brand/90"><ArrowUp size={16} /></Button>
            </div>
          </form>
        </section>

        {/* Preview */}
        {showPanel && (
        <section className="flex min-h-0 flex-col bg-muted/30">
          <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-2.5">
            <Tabs value={tab} onValueChange={(v) => setTab(v as "preview" | "settings")}>
              <TabsList><TabsTrigger value="preview">Preview</TabsTrigger><TabsTrigger value="settings" disabled={!manifest?.settings.length}>Settings</TabsTrigger></TabsList>
            </Tabs>
            <Button size="icon" variant="ghost" className={`order-last size-8 text-ink-3 ${tab === "preview" ? "" : "ml-auto"}`} aria-label="Close preview panel" title="Close panel" onClick={() => setPanelOpen(false)}><X size={16} /></Button>
            {preview && tab === "preview" && (
              <div className="ml-auto flex items-center gap-2 text-[13px]">
                <Eye size={14} className="text-ink-3" />
                <Select value={String(viewAs)} onValueChange={(v) => { const id = Number(v); setViewAs(id); void refreshToken(preview.versionId, id); }}>
                  <SelectTrigger size="sm" className="w-56 bg-card" aria-label="View as"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {props.users.map((u) => <SelectItem key={u.id} value={String(u.id)}>{u.id === props.me ? "You" : u.name} <span className="text-muted-foreground">{u.title.replace("General Manager, ", "GM, ")}</span></SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {tab === "settings" && manifest ? (
              <SettingsForm appId={props.app.id} manifest={manifest} values={props.settingsValues} overrides={props.settingsOverrides} locations={props.locations} onSaved={() => preview && refreshToken(preview.versionId)} />
            ) : !preview ? (
              <div className="grid h-full place-items-center text-center text-[13.5px] text-ink-3">
                <div><Wrench className="mx-auto mb-2" size={20} />The preview appears here after the first build.</div>
              </div>
            ) : (
              <div className="mx-auto max-w-[1100px]">
                <TestRunBar appId={props.app.id} as={viewAs !== props.me ? props.users.find((u) => u.id === viewAs)?.name ?? null : null}
                  saves={Boolean(manifest?.collections.length)} onCleared={() => refreshToken(preview.versionId)} />
                {/* keep the chat usable while testing: the builder says what to change there */}
                {manifest && manifest.inputs.length > 0 && (
                  <div className="mb-4 rounded-lg border border-border bg-card p-4">
                    <p className="mb-3 text-xs text-ink-3">{opensDirect(manifest) ? "Opens straight to results with these defaults. People can change them as filters." : "What people fill in before the app opens"}</p>
                    <InputForm compact inputs={manifest.inputs} defaults={props.inputDefaults} locations={viewAs === props.me ? props.locations : props.locations}
                      dataThrough={props.dataThrough} customCoordinates={viewAs === props.me} submitLabel={opensDirect(manifest) ? "Update preview" : "Run preview"} onSubmit={(v) => setInputs(encodeInputs(v))} />
                  </div>
                )}
                <AppFrame versionId={preview.versionId} token={preview.token} inputs={inputs} minHeight={520}
                  onEvent={(ev) => {
                    if (ev.type === "ready") freshBuild.current = false;
                    if (ev.type === "error" && freshBuild.current && !busy) { freshBuild.current = false; void send({ kind: "preview_error", message: ev.message ?? "Unknown error" }); }
                  }} />
              </div>
            )}
          </div>
        </section>
        )}
      </div>

      <PublishDialog open={publishOpen} onOpenChange={setPublishOpen} app={props.app} locations={props.locations}
        needs={(manifest?.connections ?? []).filter((c) => !connected[c]).map((c) => props.connections.find((x) => x.provider === c)?.label ?? c)}
        onDone={() => { setPublishOpen(false); router.refresh(); }} />
    </div>
  );
}

/**
 * The "not stuck" line under the chat while the builder works: what it is doing, how long this run has taken, and,
 * when the server goes quiet (it sends a heartbeat every 5 s), whether the wait is the connection rather than the build.
 */
function Activity({ label, startedAt, lastHeard }: { label: string; startedAt: number; lastHeard: React.RefObject<number> }) {
  const [now, setNow] = useState(startedAt);
  const [online, setOnline] = useState(true);
  const [quiet, setQuiet] = useState(0);
  useEffect(() => {
    const tick = () => { setNow(Date.now()); setOnline(navigator.onLine); setQuiet(Math.round((Date.now() - lastHeard.current) / 1000)); };
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [lastHeard]);
  const secs = Math.max(0, Math.round((now - startedAt) / 1000));
  const elapsed = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
  const hint = !online ? "You're offline. The build picks up where it left off when you're back."
    : quiet >= 15 ? `Nothing from the server for ${quiet}s. This looks like a slow connection, not the build. Still trying.`
    : secs >= 45 ? "Still working. A full build usually takes one to three minutes."
    : null;
  const stalled = !online || quiet >= 15;
  return (
    <div role="status" aria-live="polite" className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex items-center gap-2 text-[13px]">
        {stalled ? <CircleAlert size={14} className="shrink-0 text-warning" /> : <Loader2 size={14} className="shrink-0 animate-spin text-brand" />}
        <span className="min-w-0 flex-1 truncate font-medium">{label}…</span>
        <span className="num text-xs text-ink-3 tabular-nums" aria-hidden>{elapsed}</span>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className={`h-full w-1/3 rounded-full ${stalled ? "bg-warning/60" : "activity-slide bg-brand"}`} />
      </div>
      {hint && <p className={`mt-2 text-xs leading-snug ${stalled ? "text-warning" : "text-ink-3"}`}>{hint}</p>}
    </div>
  );
}

function Bubble({ who, children }: { who: "user" | "agent"; children: React.ReactNode }) {
  return who === "user"
    ? <div className="ml-8 rounded-lg bg-brand/10 px-3 py-2 text-[13.5px] whitespace-pre-wrap">{children}</div>
    : <div className="mr-4 text-[13.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{typeof children === "string" ? rich(children) : children}</div>;
}

/** The agent sometimes writes **bold** and `code`; show them as formatting instead of raw symbols. */
function rich(text: string): React.ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>
    : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <span key={i} className="font-medium">{part.slice(1, -1)}</span>
    : part);
}

/**
 * The preview is a test run: the real app on real data, as any person, where saving works but only creates test data.
 * This bar says so, and lets the builder wipe what the test runs saved.
 */
function TestRunBar({ appId, as, saves, onCleared }: { appId: number; as: string | null; saves: boolean; onCleared: () => void }) {
  const [state, setState] = useState<"idle" | "clearing" | string>("idle");
  const clear = async () => {
    setState("clearing");
    const r = await clearTestDataAction(appId);
    setState(r.ok ? (r.removed ? `Removed ${r.removed} test ${r.removed === 1 ? "entry" : "entries"}.` : "No test data to remove.") : r.error ?? "Couldn't clear the test data.");
    if (r.ok) onCleared();
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-card px-3 py-2 text-[13px] text-ink-2">
      <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-brand uppercase">Test run</span>
      <span className="min-w-0 flex-1">
        {as ? <>You are using the app as <strong className="font-semibold">{as}</strong>. </> : null}
        {saves ? "Try everything, including saving: what you save here is test data and your team never sees it. " : "This is the real app on your real data. "}
        Not what you expected? Say what to change in the chat.
      </span>
      {saves && (
        <span className="flex items-center gap-2">
          {state !== "idle" && state !== "clearing" && <span className="text-xs text-ink-3">{state}</span>}
          <Button size="sm" variant="outline" disabled={state === "clearing"} onClick={clear}>{state === "clearing" ? "Clearing…" : "Clear test data"}</Button>
        </span>
      )}
    </div>
  );
}

function Notice({ tone, children }: { tone: "warn" | "info" | "error"; children: React.ReactNode }) {
  const cls = tone === "error" ? "border-destructive/30 bg-[#fde8e6] text-destructive" : tone === "warn" ? "border-warning/30 bg-[#fdf0dc] text-warning" : "border-border bg-card text-ink-2";
  return <div className={`mb-3 rounded-md border px-3 py-2 text-[13px] ${cls}`}>{children}</div>;
}

function EventView({ e, appId, busy, connected, conns, onApprove, onRevise, onAnswer, onConnected }: {
  e: UiEvent; appId: number; busy: boolean; connected: Record<string, boolean>; conns: Conn[];
  onApprove: () => void; onRevise: (t: string) => void; onAnswer: (t: string) => void; onConnected: (provider: string) => void;
}) {
  const p = e.payload as Record<string, unknown>;
  switch (e.type) {
    case "user_message": return <Bubble who="user">{String(p.text)}</Bubble>;
    case "assistant_text": return <Bubble who="agent">{String(p.text)}</Bubble>;
    case "step": return (
      <div className={`flex items-start gap-2 text-[12.5px] ${p.status === "error" ? "text-warning" : "text-ink-3"}`}>
        {p.status === "error" ? <CircleAlert size={13} className="mt-0.5 shrink-0" /> : <Check size={13} className="mt-0.5 shrink-0" />}
        <span>{String(p.label)}</span>
      </div>
    );
    case "notice": return <p className="text-center text-xs text-ink-3">{String(p.text)}</p>;
    case "plan": return <PlanCard manifest={p.manifest as Manifest} status={String(p.status)} revision={Boolean(p.revision)} reply={(p.reply as string) ?? null} busy={busy} onApprove={onApprove} onRevise={onRevise} />;
    case "ask": {
      const options = (p.options as string[]) ?? [];
      const pending = p.status === "pending";
      return (
        <div className="rounded-lg border border-border bg-card px-4 py-3">
          <p className="text-[13.5px] [overflow-wrap:anywhere]">{rich(String(p.question))}</p>
          {options.length > 0 && (
            <div className="mt-2.5 flex flex-col gap-1.5">
              {/* Plain buttons, one per row: long answers wrap inside the card instead of running past its edge. */}
              {options.map((o) => (
                <button key={o} type="button" disabled={!pending || busy} onClick={() => onAnswer(o)}
                  className={`block w-full min-w-0 rounded-md border px-3 py-2 text-left text-[13px] leading-snug whitespace-normal [overflow-wrap:anywhere] transition-all enabled:cursor-pointer enabled:active:scale-[0.99] enabled:active:bg-brand/10 disabled:cursor-default ${
                    p.reply === o ? "border-brand bg-brand/10 font-medium text-foreground"
                    : pending ? "border-border bg-background hover:border-brand hover:bg-brand/5 disabled:opacity-60"
                    : "border-border bg-background text-ink-3"}`}>
                  {o}
                </button>
              ))}
            </div>
          )}
          {pending && <p className="mt-2 text-xs text-ink-3">Or type your own answer below.</p>}
        </div>
      );
    }
    case "connect": {
      const provider = String(p.provider);
      const c = conns.find((x) => x.provider === provider);
      return <ConnectCard provider={provider} label={String(p.label)} reason={String(p.reason ?? "")} managedAvailable={Boolean(p.managedAvailable)}
        connected={connected[provider]} last4={c?.last4 ?? null} compact onConnected={() => onConnected(provider)} />;
    }
    case "preview": return (
      <div className="flex items-center gap-2 rounded-md border border-positive/25 bg-[#e3f2ea] px-3 py-2 text-[13px] text-positive">
        <Check size={14} /> Version {String(p.number)} is ready. Try it in the preview.
      </div>
    );
    case "intake": return p.fit === "not_a_mini_app" ? null : (
      <Notice tone="info">Heads up: part of this needs something the platform doesn&apos;t offer yet ({String(p.reason)}). I&apos;ve let the Patty team know and will build what&apos;s possible.</Notice>
    );
    // Keyed by status so a card another tab (or a newer ticket) settled shows its final state after a refresh.
    case "escalation": return <TicketCard key={`${e.id}-${String(p.status)}`} appId={appId} ticket={p as unknown as React.ComponentProps<typeof TicketCard>["ticket"]} />;
    case "error": return <Notice tone="error">{String(p.message)}</Notice>;
    default: return null;
  }
}

function SettingsForm({ appId, manifest, values, overrides, locations, onSaved }: {
  appId: number; manifest: Manifest; values: Record<string, unknown>; overrides: Record<string, Record<string, unknown>>; locations: Loc[]; onSaved: () => void;
}) {
  // Per-restaurant overrides, as text: an empty box means "same as everyone".
  const [ov, setOv] = useState<Record<string, Record<string, string>>>(() => Object.fromEntries(locations.map((l) => [String(l.id),
    Object.fromEntries(manifest.settings.filter((s) => s.perLocation).map((s) => [s.key, overrides[String(l.id)]?.[s.key] === undefined ? "" : String(overrides[String(l.id)][s.key])]))])));
  const [v, setV] = useState<Record<string, string | number | boolean>>(() => Object.fromEntries(manifest.settings.map((s) => [s.key, (values[s.key] as string | number | boolean) ?? s.default])));
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="mx-auto max-w-xl rounded-lg border border-border bg-card p-5">
      <h2 className="text-[15px] font-semibold">Rules for everyone</h2>
      <p className="mt-0.5 mb-4 text-[13px] text-ink-2">GMs see these but can&apos;t change them.</p>
      <div className="flex flex-col gap-4">
        {manifest.settings.map((s) => (
          <div key={s.key}>
            <Label htmlFor={`set-${s.key}`} className="mb-1.5 text-[13px]">{s.label}</Label>
            {s.type === "boolean" ? <Switch id={`set-${s.key}`} checked={Boolean(v[s.key])} onCheckedChange={(c) => setV({ ...v, [s.key]: c })} />
              : s.type === "select" ? (
                <Select value={String(v[s.key])} onValueChange={(x) => setV({ ...v, [s.key]: x })}>
                  <SelectTrigger id={`set-${s.key}`} className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{s.options?.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              ) : (
                <div className="flex items-center gap-2">
                  {s.unit === "$" && <span className="text-sm text-ink-3">$</span>}
                  <Input id={`set-${s.key}`} type={s.type === "number" ? "number" : "text"} value={String(v[s.key] ?? "")} min={s.min} max={s.max}
                    onChange={(e) => setV({ ...v, [s.key]: s.type === "number" ? Number(e.target.value) : e.target.value })} />
                  {s.unit && s.unit !== "$" && <span className="text-sm text-ink-3">{s.unit}</span>}
                </div>
              )}
            {s.description && <p className="mt-1 text-xs text-ink-3">{s.description}</p>}
            {s.perLocation && s.type !== "boolean" && s.type !== "select" && locations.length > 1 && (
              <details className="mt-2 rounded-md border border-border px-3 py-2" open={locations.some((l) => ov[String(l.id)]?.[s.key])}>
                <summary className="cursor-pointer text-[13px] text-ink-2">Different for one restaurant</summary>
                <div className="mt-2 flex flex-col gap-2">
                  {locations.map((l) => (
                    <div key={l.id} className="flex items-center gap-2">
                      <Label htmlFor={`set-${s.key}-${l.id}`} className="w-36 shrink-0 text-[13px] font-normal">{l.name}</Label>
                      <Input id={`set-${s.key}-${l.id}`} type={s.type === "number" ? "number" : "text"} min={s.min} max={s.max} value={ov[String(l.id)]?.[s.key] ?? ""}
                        placeholder={`Same as everyone (${String(v[s.key] ?? "")})`}
                        onChange={(e) => setOv({ ...ov, [String(l.id)]: { ...ov[String(l.id)], [s.key]: e.target.value } })} />
                      {s.unit && <span className="text-sm text-ink-3">{s.unit}</span>}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        ))}
      </div>
      <div className="mt-5 flex items-center gap-3">
        <Button disabled={pending} onClick={() => start(async () => { const r = await saveSettingsAction(appId, v, ov); setMsg(r.ok ? "Saved." : r.error); if (r.ok) onSaved(); })}>Save rules</Button>
        {msg && <span className="text-[13px] text-ink-2">{msg}</span>}
      </div>
    </div>
  );
}

type LocRole = "gm" | "agm" | "kitchen_manager";
const LOC_ROLES: { id: LocRole; label: string }[] = [{ id: "gm", label: "General managers" }, { id: "agm", label: "Assistant GMs" }, { id: "kitchen_manager", label: "Kitchen managers" }];

function PublishDialog({ open, onOpenChange, app, locations, needs, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; app: AppInfo; locations: Loc[]; needs: string[]; onDone: () => void;
}) {
  const staff = app.audiences.filter((a) => a.role !== "corporate");
  const initialGm = staff.some((a) => a.locationId === null) ? "all" : staff.length ? "some" : app.status === "published" ? "none" : "all";
  const [roles, setRoles] = useState<LocRole[]>(() => { const r = LOC_ROLES.map((x) => x.id).filter((id) => staff.some((a) => a.role === id)); return r.length ? r : ["gm"]; });
  const [corporate, setCorporate] = useState(app.status === "published" ? app.audiences.some((a) => a.role === "corporate") : true);
  const [gm, setGm] = useState<"none" | "all" | "some">(initialGm);
  const [locs, setLocs] = useState<number[]>([...new Set(staff.filter((a) => a.locationId).map((a) => a.locationId!))]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const publish = () => start(async () => {
    setError(null);
    const audience: Audience = { corporate, gm: gm === "some" ? locs : gm, roles };
    const r = await publishAction(app.id, audience);
    if (r.ok) onDone(); else setError(r.error);
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{app.status === "published" ? "Publish changes" : "Publish this app"}</DialogTitle>
          <DialogDescription>It appears in the Apps list and sidebar for the people you pick. They&apos;ll see a &quot;new app&quot; notice.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 py-1 text-[13.5px]">
          <label className="flex items-center gap-2.5"><Checkbox checked={corporate} onCheckedChange={(c) => setCorporate(Boolean(c))} /> Corporate team</label>
          <div>
            <p className="mb-2 font-medium">Location teams</p>
            <div className="mb-3 flex flex-wrap gap-x-5 gap-y-2">
              {LOC_ROLES.map((r) => (
                <label key={r.id} className="flex items-center gap-2"><Checkbox checked={roles.includes(r.id)} disabled={gm === "none"} onCheckedChange={(c) => setRoles(c ? [...roles, r.id] : roles.filter((x) => x !== r.id))} /> {r.label}</label>
              ))}
            </div>
            <div className="flex flex-col gap-2">
              {(["all", "some", "none"] as const).map((k) => (
                <label key={k} className="flex items-center gap-2.5">
                  <input type="radio" name="gm" checked={gm === k} onChange={() => setGm(k)} className="accent-[var(--brand)]" />
                  {k === "all" ? "All locations" : k === "some" ? "Only some locations" : "No location teams"}
                </label>
              ))}
            </div>
            {gm === "some" && (
              <div className="mt-2 ml-6 grid grid-cols-2 gap-2">
                {locations.map((l) => (
                  <label key={l.id} className="flex items-center gap-2"><Checkbox checked={locs.includes(l.id)} onCheckedChange={(c) => setLocs(c ? [...locs, l.id] : locs.filter((x) => x !== l.id))} /> {l.name}</label>
                ))}
              </div>
            )}
          </div>
          {needs.length > 0 && <p className="rounded-md bg-[#fdf0dc] px-3 py-2 text-[13px] text-warning">Connect {needs.join(", ")} first. The preview is using sample data until then.</p>}
          {error && <p className="text-[13px] text-destructive">{error}</p>}
        </div>
        <DialogFooter className="gap-2">
          {app.status === "published" && (
            <Button variant="ghost" disabled={pending} onClick={() => start(async () => { await unpublishAction(app.id); onDone(); })}>Unpublish</Button>
          )}
          <Button className="bg-brand text-white hover:bg-brand/90" disabled={pending || needs.length > 0} onClick={publish}>{pending ? "Publishing…" : "Publish"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

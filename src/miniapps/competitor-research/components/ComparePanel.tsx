import { useEffect, useState } from "react";
import { platform, useCollection, useData } from "@platform/sdk";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Pin, PinOff, Sparkles, Star } from "lucide-react";
import { priceLabel, type Place } from "../lib/places";

type Note = { placeId: string; name: string; note: string; pinned: boolean };
type Comparison = { pricePosition: "cheaper" | "similar" | "pricier" | "unknown"; summary: string; overlap: string[]; gaps: string[]; opportunities: string[] };

const POSITION = { cheaper: "They look cheaper than us", similar: "Similar prices to us", pricier: "They look pricier than us", unknown: "Price position unclear" };

/** Details for one competitor: AI menu & price comparison against our menu, plus shared notes. */
export function ComparePanel({ place, focus }: { place: Place; focus: string }) {
  const menu = useData("menu");
  const notes = useCollection<Note>("competitor_notes", { where: { placeId: place.id } });
  const [result, setResult] = useState<Comparison | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [draft, setDraft] = useState("");
  const existing = notes.records[0];

  useEffect(() => { setResult(null); setState("idle"); setDraft(""); }, [place.id]);
  useEffect(() => { if (existing) setDraft(existing.note); }, [existing?.id]);

  async function compare() {
    if (!menu.data) return;
    setState("loading");
    const ours = menu.data.map((m) => `${m.name} (${m.category}) $${m.price.toFixed(2)}`).join("\n");
    const prompt = `Our restaurant (${platform.context.tenant.name}, ${platform.context.tenant.cuisine}) menu:\n${ours}\n\n` +
      `Competitor: ${place.name}, ${place.type}, price level ${priceLabel(place.price)}, rating ${place.rating ?? "n/a"} from ${place.reviews} reviews, ${place.address}.\n` +
      (focus ? `Focus on: ${focus}\n` : "") +
      `We don't have their actual menu. Based on what this kind of restaurant usually sells and its price level, estimate how their menu and prices compare to ours.\n` +
      `Reply with JSON only: {"pricePosition":"cheaper|similar|pricier|unknown","summary":"2 sentences","overlap":["dishes/categories we both sell"],"gaps":["things they likely offer that we don't"],"opportunities":["1-3 concrete ideas for us"]}`;
    try {
      const { text } = await platform.ai.complete({ prompt, maxTokens: 700 });
      const json = text.replace(/```(json)?/g, "").trim();
      const parsed = JSON.parse(json.slice(json.indexOf("{"), json.lastIndexOf("}") + 1)) as Comparison;
      setResult(parsed); setState("idle");
    } catch {
      setState("error");
    }
  }

  async function saveNote(pinned = existing?.pinned ?? false) {
    const data = { placeId: place.id, name: place.name, note: draft.trim(), pinned };
    if (existing) await notes.collection.update(existing.id, data);
    else await notes.collection.insert(data);
    notes.reload();
  }

  return (
    <Card>
      <CardHeader>
        <CardDescription>{place.type} · {place.distanceMi.toFixed(1)} mi away</CardDescription>
        <CardTitle className="text-xl">{place.name}</CardTitle>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {place.rating !== null && <span className="inline-flex items-center gap-1"><Star className="size-3.5 fill-current text-brand" /> {place.rating.toFixed(1)} ({place.reviews.toLocaleString()})</span>}
          <Badge variant="secondary">{priceLabel(place.price)}</Badge>
          <span>{place.address}</span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!result && state !== "loading" && (
          <Button onClick={compare} disabled={!menu.data} className="self-start bg-brand text-white hover:bg-brand/90">
            <Sparkles className="size-4" /> Compare their menu to ours
          </Button>
        )}
        {state === "loading" && <Skeleton className="h-28 w-full" />}
        {state === "error" && <p className="text-sm text-destructive">The comparison didn&apos;t come back in a usable form. Try again.</p>}
        {result && (
          <div className="flex flex-col gap-3 text-sm">
            <p className="font-medium">{POSITION[result.pricePosition] ?? POSITION.unknown}</p>
            <p className="text-muted-foreground">{result.summary}</p>
            <List title="We both sell" items={result.overlap} />
            <List title="They likely have, we don't" items={result.gaps} />
            <List title="Ideas for us" items={result.opportunities} />
            <p className="text-xs text-muted-foreground">Estimated by AI from their category, price level and reviews. Google doesn&apos;t provide competitor menus.</p>
          </div>
        )}
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <label htmlFor="note" className="text-sm font-medium">Team notes</label>
          <Textarea id="note" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What did you notice? Prices, promos, lines at lunch…" />
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => saveNote()} disabled={!draft.trim()}>Save note</Button>
            <Button size="sm" variant="ghost" onClick={() => saveNote(!existing?.pinned)} disabled={!draft.trim() && !existing}>
              {existing?.pinned ? <><PinOff className="size-4" /> Unpin</> : <><Pin className="size-4" /> Pin</>}
            </Button>
          </div>
          {existing && <p className="text-xs text-muted-foreground">Last saved by {existing.createdByName}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items?.length) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="mt-1 list-disc pl-5">{items.map((i) => <li key={i}>{i}</li>)}</ul>
    </div>
  );
}

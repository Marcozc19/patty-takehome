import { useEffect, useState } from "react";
import { platform, useCollection, type PlaceInput } from "@platform/sdk";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Pin, Star } from "lucide-react";
import { nearbyRestaurants, priceLabel, type Place } from "./lib/places";
import { CompetitorMap } from "./components/CompetitorMap";
import { ComparePanel } from "./components/ComparePanel";

/**
 * Competitor Research (type: explorer).
 * Inputs (location, radius, focus) come from the platform's "Use" form. Map + list in the middle, details on selection.
 */
export default function App() {
  const center = (platform.inputs.center as PlaceInput | null) ?? { locationId: platform.context.locations[0]?.id ?? null, ...platform.context.locations[0] };
  const radiusMiles = Number(platform.inputs.radiusMiles ?? 1) || 1;
  const focus = typeof platform.inputs.focus === "string" ? platform.inputs.focus : "";
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [sample, setSample] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const pins = useCollection<{ placeId: string; pinned: boolean }>("competitor_notes", { where: { pinned: true } });
  const pinned = new Set(pins.records.map((p) => p.placeId));

  useEffect(() => {
    nearbyRestaurants(center, radiusMiles)
      .then((r) => { setPlaces(r.places); setSample(r.sample); setSelected(r.places[0]?.id ?? null); })
      .catch((e: Error) => setError(e.message));
  }, [center.lat, center.lng, radiusMiles]);

  if (error) return <Alert variant="destructive"><AlertDescription>Couldn&apos;t load nearby restaurants: {error}</AlertDescription></Alert>;
  if (!places) return <div className="flex flex-col gap-4"><Skeleton className="h-[420px] w-full" /><Skeleton className="h-40 w-full" /></div>;

  const rated = places.filter((p) => p.rating !== null);
  const avgRating = rated.length ? rated.reduce((s, p) => s + (p.rating ?? 0), 0) / rated.length : null;
  const sel = places.find((p) => p.id === selected) ?? null;

  return (
    <div className="flex flex-col gap-5">
      {sample && (
        <Alert><AlertDescription>Showing sample restaurants. Connect Google Places in the builder to see real competitors.</AlertDescription></Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Competitors nearby" value={String(places.length)} hint={`within ${radiusMiles} mi of ${center.name}`} />
        <Stat label="Average rating" value={avgRating ? avgRating.toFixed(1) : "—"} hint={`across ${rated.length} rated places`} />
        <Stat label="Closest" value={places[0] ? `${places[0].distanceMi.toFixed(1)} mi` : "—"} hint={places[0]?.name ?? "None found"} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <div className="flex flex-col gap-4">
          <CompetitorMap center={center} radiusMiles={radiusMiles} places={places} selectedId={selected} onSelect={setSelected} />
          <Card className="py-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Restaurant</TableHead><TableHead>Rating</TableHead><TableHead>Price</TableHead><TableHead className="text-right">Distance</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {places.map((p) => (
                  <TableRow key={p.id} onClick={() => setSelected(p.id)} className={`cursor-pointer ${p.id === selected ? "bg-muted" : ""}`}>
                    <TableCell>
                      <div className="flex items-center gap-1.5 font-medium">{pinned.has(p.id) && <Pin className="size-3.5 text-brand" />}{p.name}</div>
                      <div className="text-xs text-muted-foreground">{p.type}</div>
                    </TableCell>
                    <TableCell>{p.rating !== null ? <span className="inline-flex items-center gap-1"><Star className="size-3.5 fill-current text-brand" />{p.rating.toFixed(1)}</span> : "—"}</TableCell>
                    <TableCell>{priceLabel(p.price)}</TableCell>
                    <TableCell className="text-right">{p.distanceMi.toFixed(1)} mi</TableCell>
                  </TableRow>
                ))}
                {places.length === 0 && <TableRow><TableCell colSpan={4} className="text-muted-foreground">No restaurants found. Try a bigger radius.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </Card>
        </div>
        <div>{sel ? <ComparePanel place={sel} focus={focus} /> : <p className="text-sm text-muted-foreground">Pick a restaurant on the map or in the list.</p>}</div>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl">{value}</CardTitle></CardHeader>
      <CardContent className="px-4 text-xs text-muted-foreground">{hint}</CardContent>
    </Card>
  );
}

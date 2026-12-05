"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { InputDef } from "@/server/apps/manifest";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type Loc = { id: number; name: string; lat: number; lng: number };
type Values = Record<string, unknown>;

/**
 * The "Use" form: rendered by the platform from the manifest's `inputs`, so every app asks for
 * its inputs the same way and the app opens straight to results.
 */
export function InputForm({ inputs, defaults, locations, dataThrough, errors, submitLabel = "Run", onSubmit, compact, customCoordinates = false, busy = false }: {
  inputs: InputDef[]; defaults: Values; locations: Loc[]; dataThrough: string; errors?: Record<string, string>;
  /** Corporate only: location inputs may also take latitude/longitude. Location staff just get their restaurant. */
  customCoordinates?: boolean;
  submitLabel?: string; onSubmit: (values: Values) => void; compact?: boolean;
  /** The submit is in flight (e.g. the results page is loading): spinner on the button, no second press. */
  busy?: boolean;
}) {
  const [values, setValues] = useState<Values>(defaults);
  const set = (k: string, v: unknown) => setValues((s) => ({ ...s, [k]: v }));
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); onSubmit(values); }}
      className={compact ? "flex flex-wrap items-end gap-3" : "grid gap-4 sm:grid-cols-2"}
    >
      {inputs.map((def) => (
        <div key={def.key} className={def.type === "textarea" ? (compact ? "min-w-72 flex-1" : "sm:col-span-2") : compact ? "min-w-44" : ""}>
          <Label htmlFor={`in-${def.key}`} className="mb-1.5 text-[13px]">
            {def.label}{!def.required && <span className="font-normal text-ink-3"> (optional)</span>}
          </Label>
          <Field def={def} value={values[def.key]} onChange={(v) => set(def.key, v)} locations={locations} dataThrough={dataThrough} customCoordinates={customCoordinates} />
          {errors?.[def.key] ? <p className="mt-1 text-xs text-destructive">{errors[def.key]}</p>
            : def.description && !compact ? <p className="mt-1 text-xs text-ink-3">{def.description}</p> : null}
        </div>
      ))}
      <div className={compact ? "pb-0.5" : "sm:col-span-2"}>
        <Button type="submit" disabled={busy} aria-busy={busy || undefined} className="bg-brand text-white hover:bg-brand/90 disabled:opacity-80">{busy && <Loader2 className="animate-spin" aria-hidden />}{submitLabel}</Button>
      </div>
    </form>
  );
}

function Field({ def, value, onChange, locations, dataThrough, customCoordinates }: {
  def: InputDef; value: unknown; onChange: (v: unknown) => void; locations: Loc[]; dataThrough: string; customCoordinates: boolean;
}) {
  const id = `in-${def.key}`;
  switch (def.type) {
    case "textarea":
      return <Textarea id={id} value={String(value ?? "")} placeholder={def.placeholder} onChange={(e) => onChange(e.target.value)} rows={3} className="bg-card" />;
    case "number":
      return (
        <div className="flex items-center gap-2">
          {def.unit === "$" && <span className="text-sm text-ink-3">$</span>}
          <Input id={id} type="number" inputMode="decimal" style={{ maxWidth: 140 }} value={value === null || value === undefined ? "" : String(value)} min={def.min} max={def.max}
            step="any" placeholder={def.placeholder} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} className="bg-card" />
          {def.unit && def.unit !== "$" && <span className="text-sm text-ink-3">{def.unit}</span>}
        </div>
      );
    case "boolean":
      return <div className="flex h-9 items-center"><Switch id={id} checked={Boolean(value)} onCheckedChange={onChange} /></div>;
    case "select":
      return (
        <Select value={String(value ?? "")} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full bg-card"><SelectValue placeholder="Choose…" /></SelectTrigger>
          <SelectContent>{def.options?.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
      );
    case "month": {
      const months = recentMonths(dataThrough, 12);
      return (
        <Select value={String(value ?? "")} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full bg-card"><SelectValue placeholder="Choose a month" /></SelectTrigger>
          <SelectContent>{months.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
        </Select>
      );
    }
    case "date":
      return <Input id={id} type="date" value={String(value ?? "")} max={dataThrough} onChange={(e) => onChange(e.target.value)} className="bg-card" />;
    case "location":
      return <LocationField id={id} allowCustom={Boolean(def.allowCustomCoordinates) && customCoordinates} value={value as Record<string, unknown> | null} onChange={onChange} locations={locations} />;
    default:
      return <Input id={id} value={String(value ?? "")} placeholder={def.placeholder} onChange={(e) => onChange(e.target.value)} className="bg-card" />;
  }
}

function LocationField({ id, allowCustom, value, onChange, locations }: {
  id: string; allowCustom: boolean; value: Record<string, unknown> | null; onChange: (v: unknown) => void; locations: Loc[];
}) {
  // One restaurant and no coordinates option: nothing to choose, so just show it.
  if (!allowCustom && locations.length === 1) return <p id={id} className="flex h-9 items-center text-sm">{locations[0].name}</p>;
  const custom = value && (value.locationId === null || value.locationId === undefined);
  const sel = custom ? "custom" : value?.locationId ? String(value.locationId) : "";
  return (
    <div className="flex flex-col gap-2">
      <Select value={sel} onValueChange={(v) => {
        if (v === "custom") onChange({ locationId: null, lat: value?.lat ?? locations[0]?.lat ?? "", lng: value?.lng ?? locations[0]?.lng ?? "", name: "" });
        else { const l = locations.find((x) => String(x.id) === v)!; onChange({ locationId: l.id, name: l.name, lat: l.lat, lng: l.lng }); }
      }}>
        <SelectTrigger id={id} className="w-full bg-card"><SelectValue placeholder="Choose a location" /></SelectTrigger>
        <SelectContent>
          {locations.map((l) => <SelectItem key={l.id} value={String(l.id)}>{l.name}</SelectItem>)}
          {allowCustom && <SelectItem value="custom">Somewhere else (latitude and longitude)…</SelectItem>}
        </SelectContent>
      </Select>
      {custom && (
        <div className="flex gap-2">
          <Input aria-label="Latitude" placeholder="Latitude" inputMode="decimal" value={String(value?.lat ?? "")} onChange={(e) => onChange({ ...value, lat: e.target.value })} className="bg-card" />
          <Input aria-label="Longitude" placeholder="Longitude" inputMode="decimal" value={String(value?.lng ?? "")} onChange={(e) => onChange({ ...value, lng: e.target.value })} className="bg-card" />
        </div>
      )}
    </div>
  );
}

export function recentMonths(dataThrough: string, n: number) {
  const [y, m] = dataThrough.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const dt = new Date(Date.UTC(y, m - 1 - i, 1));
    const value = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    return { value, label: dt.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) + (i === 0 ? " (so far)" : "") };
  });
}

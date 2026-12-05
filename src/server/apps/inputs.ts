import "server-only";
import type { Ctx } from "../context";
import type { InputDef, Manifest } from "./manifest";
import { lastFullMonth } from "@/lib/inputs-codec";

export type PlaceInput = { locationId: number | null; name: string; lat: number; lng: number };
export type InputValue = string | number | boolean | PlaceInput | null;
export type InputResult = { ok: true; values: Record<string, InputValue> } | { ok: false; errors: Record<string, string> };

/** Defaults shown in the form before the user changes anything. */
export function inputDefaults(ctx: Ctx, manifest: Manifest, dataThrough: string): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const def of manifest.inputs) out[def.key] = defaultFor(ctx, def, dataThrough);
  return out;
}

function defaultFor(ctx: Ctx, def: InputDef, dataThrough: string): InputValue {
  switch (def.type) {
    case "month": return typeof def.default === "string" && /^\d{4}-\d{2}$/.test(def.default) ? def.default : lastFullMonth(dataThrough);
    case "date": return typeof def.default === "string" ? def.default : dataThrough;
    case "location": {
      const l = ctx.locations[0];
      return l ? { locationId: l.id, name: l.name, lat: l.lat, lng: l.lng } : null;
    }
    case "boolean": return typeof def.default === "boolean" ? def.default : false;
    case "number": return typeof def.default === "number" ? def.default : null;
    case "select": return def.default !== undefined ? String(def.default) : def.options?.[0]?.value ?? null;
    default: return def.default !== undefined ? String(def.default) : "";
  }
}

/**
 * Validate submitted inputs against the manifest. Never trusts the client for location coordinates:
 * a picked location must be one of the user's own, and its lat/lng are filled in from the platform.
 */
export function resolveInputs(ctx: Ctx, manifest: Manifest, raw: Record<string, unknown>, dataThrough: string): InputResult {
  const values: Record<string, InputValue> = {};
  const errors: Record<string, string> = {};
  for (const def of manifest.inputs) {
    const v = raw[def.key];
    const empty = v === undefined || v === null || v === "";
    if (empty) {
      if (def.required && def.type !== "boolean") errors[def.key] = `${def.label} is required.`;
      values[def.key] = def.type === "boolean" ? false : defaultFor(ctx, def, dataThrough) ?? null;
      if (def.required && def.type !== "boolean") continue;
      continue;
    }
    switch (def.type) {
      case "number": {
        const n = Number(v);
        if (!Number.isFinite(n)) { errors[def.key] = `${def.label} must be a number.`; break; }
        if (def.min !== undefined && n < def.min) { errors[def.key] = `${def.label} must be at least ${def.min}.`; break; }
        if (def.max !== undefined && n > def.max) { errors[def.key] = `${def.label} must be at most ${def.max}.`; break; }
        values[def.key] = n; break;
      }
      case "boolean": values[def.key] = v === true || v === "true" || v === "on"; break;
      case "select": {
        const s = String(v);
        if (!def.options?.some((o) => o.value === s)) { errors[def.key] = `Pick one of the options for ${def.label}.`; break; }
        values[def.key] = s; break;
      }
      case "month": {
        const s = String(v);
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) { errors[def.key] = `${def.label} must be a month.`; break; }
        values[def.key] = s; break;
      }
      case "date": {
        const s = String(v);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) { errors[def.key] = `${def.label} must be a date.`; break; }
        values[def.key] = s; break;
      }
      case "location": {
        const o = (typeof v === "object" ? v : {}) as Record<string, unknown>;
        if (o.locationId !== undefined && o.locationId !== null && o.locationId !== "") {
          const loc = ctx.locations.find((l) => l.id === Number(o.locationId));
          if (!loc) { errors[def.key] = `That location isn't available to you.`; break; }
          values[def.key] = { locationId: loc.id, name: loc.name, lat: loc.lat, lng: loc.lng };
        } else if (def.allowCustomCoordinates && ctx.role === "corporate") {
          // Location staff never type coordinates: their restaurant is the location. Corporate may scout a new spot.
          const lat = Number(o.lat), lng = Number(o.lng);
          if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
            errors[def.key] = "Enter a latitude between -90 and 90 and a longitude between -180 and 180."; break;
          }
          values[def.key] = { locationId: null, name: String(o.name ?? "").slice(0, 80) || `${lat.toFixed(4)}, ${lng.toFixed(4)}`, lat, lng };
        } else errors[def.key] = `Pick a location for ${def.label}.`;
        break;
      }
      default: {
        const s = String(v).slice(0, def.type === "textarea" ? 2000 : 200);
        values[def.key] = s;
      }
    }
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

/** One-line summary for the "You chose" bar above a running app. */
export function describeInput(def: InputDef, v: InputValue): string {
  if (v === null || v === undefined || v === "") return "—";
  if (def.type === "location" && typeof v === "object") return v.name;
  if (def.type === "boolean") return v ? "Yes" : "No";
  if (def.type === "select") return def.options?.find((o) => o.value === v)?.label ?? String(v);
  if (def.type === "month" && typeof v === "string") {
    const [y, m] = v.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  }
  if (def.type === "number") {
    if (def.unit === "$") return `$${Number(v).toLocaleString()}`;
    const unit = def.unit ? (Number(v) === 1 ? def.unit.replace(/s$/, "") : def.unit) : "";
    return `${v}${unit ? ` ${unit}` : ""}`;
  }
  const s = String(v);
  return s.length > 60 ? s.slice(0, 57) + "…" : s;
}

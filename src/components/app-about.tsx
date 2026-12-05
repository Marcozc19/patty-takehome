import type { Manifest, SettingDef } from "@/server/apps/manifest";
import { RESOURCE_LABEL, PROVIDER_LABEL } from "@/server/apps/manifest";
import { Card } from "@/components/ui/card";

type SettingView = SettingDef & { value: unknown };

/**
 * "About this app": the input → output contract, rendered from the manifest.
 * Same source as the builder's plan card, so what corporate approved is exactly what users see.
 */
export function AppAbout({ manifest, settings, role, dataThrough }: {
  manifest: Manifest; settings: SettingView[]; role: "corporate" | "gm" | "agm" | "kitchen_manager"; dataThrough: string;
}) {
  const cols = [
    { title: "Uses", items: manifest.about.uses },
    { title: "You choose", items: manifest.about.youChoose.length ? manifest.about.youChoose : ["Nothing. It opens with your results."] },
    { title: "You get", items: manifest.about.youGet },
  ];
  return (
    <Card className="gap-0 py-0 shadow-none">
      <div className="grid gap-px overflow-hidden rounded-[inherit] bg-rule-soft md:grid-cols-3">
        {cols.map((c) => (
          <div key={c.title} className="bg-card px-5 py-4">
            <h3 className="text-xs font-medium text-ink-3">{c.title}</h3>
            <ul className="mt-1.5 space-y-1 text-[13.5px] leading-snug">
              {c.items.map((i) => <li key={i}>{i}</li>)}
            </ul>
          </div>
        ))}
      </div>
      {(
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5 border-t border-rule-soft px-5 py-3 text-[12.5px] text-ink-2">
          {settings.length > 0 && (
            <span>
              <span className="text-ink-3">{role !== "corporate" ? "Rules set by corporate: " : "Current settings: "}</span>
              {settings.map((s, i) => (
                <span key={s.key}>{i > 0 && ", "}{s.label.toLowerCase()} <span className="font-medium text-foreground">{fmt(s)}</span></span>
              ))}
            </span>
          )}
          <span><span className="text-ink-3">Reads: </span>{["Locations", ...manifest.data.map((d) => RESOURCE_LABEL[d])].join(", ")}
            {manifest.connections.map((c) => `, ${PROVIDER_LABEL[c]}`).join("")}</span>
          <span><span className="text-ink-3">Data through </span>{new Date(dataThrough + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</span>
        </div>
      )}
    </Card>
  );
}

function fmt(s: SettingView) {
  if (s.type === "boolean") return s.value ? "on" : "off";
  if (s.type === "select") return s.options?.find((o) => o.value === s.value)?.label ?? String(s.value);
  if (s.unit === "$") return `$${Number(s.value).toLocaleString()}`;
  return `${s.value}${s.unit ? ` ${s.unit}` : ""}`;
}

import { MapContainer, TileLayer, Circle, CircleMarker, Popup, Tooltip } from "react-leaflet";
import type { PlaceInput } from "@platform/sdk";
import type { Place } from "../lib/places";

/** Map of the chosen location, the search radius, and competitors (selected one highlighted). */
export function CompetitorMap({ center, radiusMiles, places, selectedId, onSelect }: {
  center: PlaceInput; radiusMiles: number; places: Place[]; selectedId: string | null; onSelect: (id: string) => void;
}) {
  const zoom = radiusMiles <= 0.5 ? 15 : radiusMiles <= 1.5 ? 14 : radiusMiles <= 3 ? 13 : radiusMiles <= 6 ? 12 : 11;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <MapContainer center={[center.lat, center.lng]} zoom={zoom} style={{ height: 420, width: "100%" }} scrollWheelZoom={false}>
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="© OpenStreetMap" />
        <Circle center={[center.lat, center.lng]} radius={radiusMiles * 1609.34} pathOptions={{ color: "#64748b", weight: 1, fillOpacity: 0.04 }} />
        <CircleMarker center={[center.lat, center.lng]} radius={9} pathOptions={{ color: "#ffffff", weight: 2, fillColor: "var(--brand)", fillOpacity: 1 }}>
          <Tooltip permanent direction="top" offset={[0, -8]}>{center.name}</Tooltip>
        </CircleMarker>
        {places.map((p) => {
          const sel = p.id === selectedId;
          return (
            <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={sel ? 9 : 6}
              pathOptions={{ color: sel ? "#111827" : "#ffffff", weight: 2, fillColor: sel ? "#111827" : "#475569", fillOpacity: 0.9 }}
              eventHandlers={{ click: () => onSelect(p.id) }}>
              <Popup>{p.name}</Popup>
            </CircleMarker>
          );
        })}
      </MapContainer>
    </div>
  );
}

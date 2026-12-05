import { platform, type PlaceInput } from "@platform/sdk";

export type Place = {
  id: string; name: string; address: string; lat: number; lng: number;
  rating: number | null; reviews: number; price: number | null; type: string; distanceMi: number;
};

type ApiPlace = {
  id: string; displayName?: { text: string }; formattedAddress?: string; location?: { latitude: number; longitude: number };
  rating?: number; userRatingCount?: number; priceLevel?: string; primaryTypeDisplayName?: { text: string };
};

const PRICE: Record<string, number> = { PRICE_LEVEL_FREE: 0, PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4 };

export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 3958.8, toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Nearby restaurants through the platform's Google Places proxy (the key is added server-side). */
export async function nearbyRestaurants(center: PlaceInput, radiusMiles: number): Promise<{ places: Place[]; sample: boolean }> {
  const res = await platform.fetch<{ places?: ApiPlace[]; _mock?: boolean; error?: { message?: string } }>("google_places", {
    path: "/v1/places:searchNearby",
    method: "POST",
    body: {
      includedTypes: ["restaurant"],
      maxResultCount: 20,
      locationRestriction: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: Math.min(radiusMiles * 1609.34, 50000) } },
    },
    fieldMask: "places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.priceLevel,places.primaryTypeDisplayName",
  });
  if (res.status >= 400) throw new Error(res.data?.error?.message ?? `Google Maps returned ${res.status}`);
  const places = (res.data?.places ?? [])
    .filter((p) => p.location)
    .map((p) => {
      const lat = p.location!.latitude, lng = p.location!.longitude;
      return {
        id: p.id, name: p.displayName?.text ?? "Unnamed", address: p.formattedAddress ?? "", lat, lng,
        rating: p.rating ?? null, reviews: p.userRatingCount ?? 0, price: p.priceLevel ? PRICE[p.priceLevel] ?? null : null,
        type: p.primaryTypeDisplayName?.text ?? "Restaurant", distanceMi: milesBetween(center, { lat, lng }),
      };
    })
    .sort((a, b) => a.distanceMi - b.distanceMi);
  return { places, sample: Boolean(res.data?._mock) };
}

export const priceLabel = (p: number | null) => (p === null ? "—" : p === 0 ? "Free" : "$".repeat(p));

/** What Google knows about one competitor beyond the map pin. Google has no menu field, so these are the real signals we compare on. */
export type PlaceDetails = {
  description: string | null;
  priceRange: { low: number; high: number } | null;
  offers: string[];
  website: string | null;
  reviews: { rating: number; text: string }[];
  sample: boolean;
};

type ApiDetails = {
  editorialSummary?: { text?: string }; websiteUri?: string;
  priceRange?: { startPrice?: { units?: string }; endPrice?: { units?: string } };
  reviews?: { rating?: number; text?: { text?: string } }[];
  _mock?: boolean; error?: { message?: string };
} & Record<string, unknown>;

const OFFERS: [string, string][] = [
  ["servesBreakfast", "breakfast"], ["servesBrunch", "brunch"], ["servesLunch", "lunch"], ["servesDinner", "dinner"],
  ["servesVegetarianFood", "vegetarian dishes"], ["servesBeer", "beer"], ["servesWine", "wine"], ["servesCocktails", "cocktails"],
  ["servesDessert", "dessert"], ["servesCoffee", "coffee"], ["takeout", "takeout"], ["delivery", "delivery"], ["dineIn", "dine-in"],
];

/** Place Details through the platform proxy: description, price range, what they serve, and recent guest reviews. */
export async function placeDetails(placeId: string): Promise<PlaceDetails> {
  const res = await platform.fetch<ApiDetails>("google_places", {
    path: `/v1/places/${placeId}`,
    method: "GET",
    fieldMask: ["editorialSummary", "priceRange", "websiteUri", "reviews", ...OFFERS.map(([k]) => k)].join(","),
  });
  if (res.status >= 400) throw new Error(res.data?.error?.message ?? `Google Maps returned ${res.status}`);
  const d = res.data ?? {};
  const low = Number(d.priceRange?.startPrice?.units), high = Number(d.priceRange?.endPrice?.units);
  return {
    description: d.editorialSummary?.text ?? null,
    priceRange: Number.isFinite(low) && low > 0 ? { low, high: Number.isFinite(high) && high > 0 ? high : low } : null,
    offers: OFFERS.filter(([k]) => d[k] === true).map(([, label]) => label),
    website: d.websiteUri ?? null,
    reviews: (d.reviews ?? []).filter((r) => r.text?.text).slice(0, 5).map((r) => ({ rating: r.rating ?? 0, text: r.text!.text!.slice(0, 500) })),
    sample: Boolean(d._mock),
  };
}

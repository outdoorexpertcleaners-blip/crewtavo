/** Small clients for keyless or key-only public APIs: Google's Solar API and the free geocoders (US Census, OpenStreetMap). (Forecasts: services/forecast.ts.) */
import { pitchFromDegrees, SQFT_PER_SQM } from "@crewtavo/core";

/** Places this close share a forecast: about a kilometer, finer than the forecast itself. */
export const placeKey = (lat: number, lng: number) => `${lat.toFixed(2)},${lng.toFixed(2)}`;

export interface RoofSegment {
  pitch: string;
  pitch_degrees: number;
  azimuth_degrees: number;
  sloped_area_sqft: number;
  plan_area_sqft: number;
}

/** Roof planes for the building nearest a point, from Google's Solar API (buildingInsights). */
export async function roofSegments(apiKey: string, lat: number, lng: number): Promise<{ segments: RoofSegment[]; imagery_date?: string } | null> {
  const params = new URLSearchParams({
    "location.latitude": String(lat),
    "location.longitude": String(lng),
    requiredQuality: "MEDIUM",
    key: apiKey,
  });
  const response = await fetch(`https://solar.googleapis.com/v1/buildingInsights:findClosest?${params}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Solar API returned ${response.status}`);
  const body = (await response.json()) as {
    imageryDate?: { year: number; month: number; day: number };
    solarPotential?: {
      roofSegmentStats?: Array<{
        pitchDegrees?: number;
        azimuthDegrees?: number;
        stats?: { areaMeters2?: number; groundAreaMeters2?: number };
      }>;
    };
  };
  const segments = (body.solarPotential?.roofSegmentStats ?? []).map((s) => ({
    pitch: pitchFromDegrees(s.pitchDegrees ?? 0),
    pitch_degrees: Math.round((s.pitchDegrees ?? 0) * 10) / 10,
    azimuth_degrees: Math.round(s.azimuthDegrees ?? 0),
    sloped_area_sqft: Math.round((s.stats?.areaMeters2 ?? 0) * SQFT_PER_SQM),
    plan_area_sqft: Math.round((s.stats?.groundAreaMeters2 ?? 0) * SQFT_PER_SQM),
  }));
  const d = body.imageryDate;
  return {
    segments,
    imagery_date: d ? `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}` : undefined,
  };
}

export interface GeocodeResult {
  lat: number;
  lng: number;
  formatted: string | null;
  /** Two-letter country code when the geocoder says (US for the Census geocoder). */
  country: string | null;
  source: "census" | "openstreetmap";
  /**
   * The street the geocoder matched, without the house number ("BURDETTE CT", "Burdette Court"),
   * when it says. Geocoders quietly put a misspelled street right, so this is how a caller can tell.
   */
  street?: string | null;
}

/**
 * What looking an address up said: where it is, "none" when the geocoders answered and don't know
 * it, or "failed" when one couldn't be reached or didn't answer properly (worth asking again later).
 */
export type AddressLookup = GeocodeResult | "none" | "failed";

/** The street of the Census's matched address: its first part, without the house number. */
const censusStreet = (matched: string) => matched.split(",")[0]!.trim().replace(/^\d+[A-Za-z]?(-\d+)?\s+/, "") || null;

/** When the Census last didn't answer properly, so the log says so once in a while, not on every lookup. */
let censusSilentLoggedAt = 0;

/** The Census geocoder (US addresses only, no key). */
async function census(query: string, timeoutMs = 10_000): Promise<AddressLookup> {
  const params = new URLSearchParams({ address: query, benchmark: "Public_AR_Current", format: "json" });
  const res = await fetch(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${params}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
  const body = res?.ok ? ((await res.json().catch(() => null)) as { result?: { addressMatches?: Array<{ matchedAddress: string; coordinates: { x: number; y: number } }> } } | null) : null;
  const matches = body?.result?.addressMatches;
  const match = Array.isArray(matches) ? matches[0] : undefined;
  if (match) return { lat: match.coordinates.y, lng: match.coordinates.x, formatted: match.matchedAddress, country: "US", source: "census", street: censusStreet(match.matchedAddress) };
  // An answer with no matches means the Census doesn't know the address; anything else, that it didn't answer.
  if (Array.isArray(matches)) return "none";
  if (Date.now() - censusSilentLoggedAt > 60 * 60 * 1000) {
    censusSilentLoggedAt = Date.now();
    console.warn(`Census geocoder didn't answer properly (${res ? `HTTP ${res.status}, ${res.headers.get("content-type") ?? "no content type"}` : "unreachable or too slow"})`);
  }
  return "failed";
}

/**
 * Address -> coordinates, from the free US Census Bureau geocoder (US addresses only, no key). With
 * `world`, an address the Census doesn't know is looked up in OpenStreetMap (Photon, free, no key),
 * so the measuring map can find places outside the US. Only these two are asked: what they say can
 * be kept with the property and shown on any map.
 */
export async function lookUpAddress(address: string, options: { world?: boolean } = {}): Promise<AddressLookup> {
  const query = address.replace(/\s+/g, " ").trim();
  if (query.length < 5) return "none";
  const found = await census(query);
  if (typeof found !== "string") return found;
  return options.world ? photon(query) : found;
}

/** The two-letter code of a US state written either way ("Georgia", "GA" -> "GA"). */
const US_STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
  "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};
const stateCode = (state: string | null | undefined) => {
  const s = (state ?? "").trim();
  return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : (US_STATES[s.toLowerCase()] ?? null);
};

/**
 * What the map says about a booked address's street, for checking how it was spelled.
 *   street  the street the map matched (without a house number): the Census's, else OpenStreetMap's
 *   spot    where the house is, to keep with the property: the Census's match, or an OpenStreetMap
 *           house with the same number. A street-wide hit has no spot (it could be anywhere on the
 *           road), and neither does a house with another number.
 * "none": neither knows a street there; "failed": neither answered. Both are asked at once, so a
 * Census that hangs (it turns some hosting networks away) doesn't use up the time a caller waits.
 * OpenStreetMap only counts a house or a road in the US, in the state asked about when one is given,
 * never a business or a landmark, and never just the town.
 */
export async function findStreet(address: { query: string; number: string | null; state: string | null }): Promise<{ street: string; spot: GeocodeResult | null } | "none" | "failed"> {
  const query = address.query.replace(/\s+/g, " ").trim();
  if (query.length < 5) return "none";
  const [fromCensus, fromMap] = await Promise.all([census(query, 5_000), photonFeatures(query, 5)]);
  if (typeof fromCensus !== "string") return { street: fromCensus.street ?? "", spot: fromCensus };
  if (fromMap === "failed") return fromCensus;
  const state = stateCode(address.state);
  const hit = fromMap.find((f) => {
    const p = f.properties;
    if (p.countrycode?.toUpperCase() !== "US") return false;
    if (state && stateCode(p.state) !== state) return false;
    if (p.type === "street") return p.osm_key === "highway" && Boolean(p.name);
    // A house: an address point or a building, not a church or a shop that happens to have one.
    return p.type === "house" && Boolean(p.street) && (p.osm_key === "place" || p.osm_key === "building" || !p.name);
  });
  if (!hit) return "none";
  const p = hit.properties;
  const street = (p.type === "street" ? p.name : p.street)!;
  const sameHouse = p.type === "house" && Boolean(address.number) && p.housenumber?.toLowerCase() === address.number!.toLowerCase();
  const spot: GeocodeResult | null = sameHouse
    ? { lat: hit.geometry.coordinates[1], lng: hit.geometry.coordinates[0], formatted: [[p.housenumber, p.street].join(" "), p.city ?? p.county, stateCode(p.state), p.postcode].filter(Boolean).join(", "), country: "US", source: "openstreetmap", street }
    : null;
  return { street, spot };
}

type PhotonFeature = { geometry: { coordinates: [number, number] }; properties: Record<string, string | undefined> };

/** OpenStreetMap search through komoot's public Photon server (fair use, no key): the features, or "failed". */
async function photonFeatures(query: string, limit: number): Promise<PhotonFeature[] | "failed"> {
  const res = await fetch(`https://photon.komoot.io/api/?${new URLSearchParams({ q: query, limit: String(limit) })}`, {
    headers: { Accept: "application/json", "User-Agent": "Crewtavo (https://github.com/jviars/crewtavo)" },
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (!res?.ok) return "failed";
  const body = (await res.json().catch(() => null)) as { features?: PhotonFeature[] } | null;
  return Array.isArray(body?.features) ? body.features : "failed";
}

/** Address -> coordinates (lookUpAddress). Null when nothing matched or the geocoder didn't answer. */
export async function geocodeAddress(address: string, options: { world?: boolean } = {}): Promise<GeocodeResult | null> {
  const found = await lookUpAddress(address, options);
  return typeof found === "string" ? null : found;
}

export interface PlaceSuggestion {
  label: string;
  detail: string | null;
  lat: number;
  lng: number;
  /** Two-letter country code. */
  country: string | null;
  /** How close in to zoom: a house, a street, or a town or landmark. */
  kind: "address" | "street" | "place";
}

// Typeahead asks again on every few keystrokes; the same text near the same place gets the same
// answer for a day, which also keeps us a fair user of the public server.
const SUGGEST_CACHE = new Map<string, { at: number; places: PlaceSuggestion[] }>();
const SUGGEST_TTL = 24 * 3600_000;

/**
 * Place suggestions as someone types (Photon, OpenStreetMap data, no key), leaning toward places
 * near `near`. Good for streets, towns and landmarks; OpenStreetMap is missing many rural US house
 * numbers, which is why a full address still goes to the Census geocoder on Enter.
 */
export async function suggestPlaces(text: string, near?: { lat: number; lng: number }): Promise<PlaceSuggestion[]> {
  const query = text.replace(/\s+/g, " ").trim();
  const key = `${query.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : ""}`;
  const cached = SUGGEST_CACHE.get(key);
  if (cached && Date.now() - cached.at < SUGGEST_TTL) return cached.places;
  const params = new URLSearchParams({ q: query, limit: "6", lang: "en" });
  if (near) {
    params.set("lat", near.lat.toFixed(4));
    params.set("lon", near.lng.toFixed(4));
    // A strong pull toward the map, so "Diamond Av" finds the one in town before one across the country.
    params.set("zoom", "12");
    params.set("location_bias_scale", "0.1");
  }
  const res = await fetch(`https://photon.komoot.io/api/?${params}`, {
    headers: { Accept: "application/json", "User-Agent": "Crewtavo (https://github.com/jviars/crewtavo)" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Photon returned ${res.status}`);
  const body = (await res.json()) as { features?: Array<{ geometry?: { coordinates?: [number, number] }; properties: Record<string, string | undefined> }> };
  const seen = new Set<string>();
  const places = (body.features ?? []).flatMap((f): PlaceSuggestion[] => {
    const [lng, lat] = f.geometry?.coordinates ?? [];
    if (typeof lat !== "number" || typeof lng !== "number") return [];
    const p = f.properties;
    const country = p.countrycode?.toUpperCase() ?? null;
    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const kind = p.housenumber ? "address" : p.type === "street" || p.osm_key === "highway" ? "street" : "place";
    const label = (kind === "address" ? street : p.name || street) || p.city || p.county || "";
    const detail = [kind === "place" && street && street !== label ? street : null, p.city !== label ? p.city ?? p.county : null, p.state, country !== "US" ? p.country : null].filter(Boolean).join(", ") || null;
    const id = `${label}|${detail}`;
    if (!label || seen.has(id)) return [];
    seen.add(id);
    return [{ label, detail, lat, lng, country, kind }];
  });
  if (SUGGEST_CACHE.size > 2000) SUGGEST_CACHE.clear();
  SUGGEST_CACHE.set(key, { at: Date.now(), places });
  return places;
}

/** OpenStreetMap search through komoot's public Photon server (fair use, no key). */
async function photon(query: string): Promise<AddressLookup> {
  const res = await fetch(`https://photon.komoot.io/api/?${new URLSearchParams({ q: query, limit: "1" })}`, {
    headers: { Accept: "application/json", "User-Agent": "Crewtavo (https://github.com/jviars/crewtavo)" },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res?.ok) return "failed";
  const body = (await res.json().catch(() => null)) as {
    features?: Array<{ geometry: { coordinates: [number, number] }; properties: Record<string, string | undefined> }>;
  } | null;
  if (!Array.isArray(body?.features)) return "failed";
  const hit = body.features[0];
  if (!hit) return "none";
  const p = hit.properties;
  const street = [p.housenumber, p.street].filter(Boolean).join(" ");
  const formatted = [p.name && p.name !== street ? p.name : null, street || null, p.city ?? p.county, p.state, p.country].filter(Boolean).join(", ") || null;
  return { lat: hit.geometry.coordinates[1], lng: hit.geometry.coordinates[0], formatted, country: p.countrycode?.toUpperCase() ?? null, source: "openstreetmap" };
}

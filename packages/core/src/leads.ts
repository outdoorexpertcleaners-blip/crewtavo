/**
 * Leads sent in by another app (apps/api/src/routes/leadsInbound.ts): a Facebook Lead Ads form,
 * through Zapier, posts each new lead to /api/leads/inbound with the business's lead key. Zapier
 * sends whatever its fields were mapped to, so the names are read loosely here, the way website
 * forms' fields are (websiteForms.ts): "First Name", "first_name" and "firstName" are all the first
 * name. Any other field comes along as an answer under its own name, so a question added to the
 * Facebook form shows on the request without changing anything here.
 *
 * The AI phone receptionist's calls come in the same way (Zapier's oe-wash-ai-booking and
 * oe-wash-ai-call-summary, "source": "AI receptionist"), so a few things here are for what a voice
 * bot sends: the name as heard ("ava testwash" is written "Ava Testwash"; "Unknown caller" is no
 * name at all), and an email read out loud ("ava dot testwash at gmail dot com" is
 * ava.testwash@gmail.com). Which client the lead goes on, and what's done when the phone is a
 * client's but the name isn't theirs, is public.inbound_lead's
 * (202612140006001_inbound_lead_caller_name.sql).
 */
import type { Brand } from "./pipeline";
import { emailKey } from "./email";

/** A field's name as names are compared: lower-case, letters and digits only. */
const spelling = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

type Role =
  | "first" | "last" | "full" | "phone" | "email" | "street" | "city" | "state" | "zip" | "brand" | "source"
  | "campaign" | "adset" | "ad" | "form" | "message" | "services" | "external_id";

const SPELLINGS: Record<Role, string[]> = {
  first: ["firstname", "fname", "first", "givenname"],
  last: ["lastname", "lname", "last", "surname", "familyname"],
  full: ["fullname", "name", "yourname", "contactname"],
  phone: ["phone", "phonenumber", "mobile", "mobilephone", "cell", "cellphone", "tel", "telephone"],
  email: ["email", "emailaddress", "youremail"],
  street: ["street", "streetaddress", "address", "address1", "addressline1", "propertyaddress", "serviceaddress"],
  city: ["city", "town"],
  state: ["state", "province", "region"],
  zip: ["zip", "zipcode", "postalcode", "postcode", "postal"],
  brand: ["brand"],
  source: ["source", "leadsource"],
  campaign: ["campaign", "campaignname"],
  adset: ["adset", "adsetname"],
  ad: ["ad", "adname"],
  form: ["form", "formname", "leadform", "leadformname"],
  message: ["message", "notes", "note", "comments", "comment", "details", "description"],
  services: ["services", "service", "whatwouldyoulikecleaned", "servicesneeded"],
  external_id: ["externalid", "leadid", "leadgenid", "facebookleadid", "fbleadid", "id"],
};
const ROLE_OF = new Map<string, Role>(Object.entries(SPELLINGS).flatMap(([role, names]) => names.map((n) => [n, role as Role])));

/** The most extra answers kept, and how long each may be. */
const MAX_ANSWERS = 30;
const MAX_VALUE = 1000;

export interface InboundLead {
  /** What the client is called when they're new: the name given, else their email or phone. */
  name: string;
  /** The name the person gave, tidied; null when they gave none (or only "Unknown caller"). */
  spokenName: string | null;
  email: string | null;
  phone: string | null;
  address: { line1?: string; city?: string; region?: string; postal_code?: string };
  brand: Brand;
  /** The new client's lead source: "Facebook" unless the Zap says otherwise. */
  source: string;
  campaign: string | null;
  adset: string | null;
  ad: string | null;
  form: string | null;
  message: string | null;
  services: string[];
  /** The other app's own id for the lead (Facebook's lead id): the same one twice makes nothing new. */
  externalId: string | null;
  /** Every other field, by its name as sent. */
  answers: Record<string, string>;
}

const text = (value: unknown, max = MAX_VALUE): string | null => {
  const raw = Array.isArray(value) ? value.map((v) => (typeof v === "string" || typeof v === "number" ? String(v) : "")).filter(Boolean).join(", ") : typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
  const tidy = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return tidy ? tidy.slice(0, max) : null;
};

/** washing or lights, from the words a Zap might send ("Washing", "pressure washing", "Christmas Lights"). */
export function leadBrand(value: unknown): Brand | null {
  const word = (text(value) ?? "").toLowerCase();
  if (!word) return null;
  if (/light|christmas|xmas|holiday/.test(word)) return "lights";
  if (/wash|clean|pressure|soft/.test(word)) return "washing";
  return null;
}

/** What a voice bot or a form sends when it has no name: not a name. */
const NOT_A_NAME = /^(unknown( caller)?|caller|customer|lead|n\/?a|none|no name|not given|anonymous|\?+|-+)$/i;

/**
 * A person's name as it should be written. One sent all in lower case or all in capitals (as a voice
 * bot or a hurried form often does) gets a capital at the start of each word and after a hyphen or
 * apostrophe ("mary-jo o'brien" is Mary-Jo O'Brien); one with capitals already is left as typed,
 * so McHugh stays McHugh. Placeholders such as "Unknown caller" are no name (null).
 */
export function tidyPersonName(value: unknown): string | null {
  const raw = text(value, 120);
  if (!raw || NOT_A_NAME.test(raw) || !/\p{L}/u.test(raw)) return null;
  if (raw !== raw.toLowerCase() && raw !== raw.toUpperCase()) return raw;
  return raw.toLowerCase().replace(/(^|[\s\-'’])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/**
 * An email address as it's read out on a call: "ava dot testwash at gmail dot com" is
 * ava.testwash@gmail.com. One that already has its @ is only trimmed and put in lower case. Null when
 * what's left still isn't a whole address, so a garbled one is left out rather than saved wrong.
 */
export function spokenEmail(value: unknown): string | null {
  const raw = text(value, 254);
  if (!raw) return null;
  if (raw.includes("@")) return emailKey(raw.replace(/\s+/g, ""));
  const said = raw.toLowerCase()
    .replace(/\s+at\s+/g, "@")
    .replace(/\s+dot\s+/g, ".")
    .replace(/\s+(underscore)\s+/g, "_")
    .replace(/\s+(dash|hyphen)\s+/g, "-")
    .replace(/\s+/g, "");
  return emailKey(said);
}

/** A Facebook form's field name as a label: "what_is_your_budget?" is "What is your budget?". */
export const leadFieldLabel = (name: string) => {
  const words = name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
};

type LeadAddress = InboundLead["address"];

/**
 * The whole address sent in the street field ("1243 Fisker Trace, Milton, GA 30004", as the AI
 * receptionist sends it), split into street, town, state and zip, so the property is saved the way
 * one typed in is and the map lookup is asked properly. Only when it ends in a town, a two-letter
 * state and a 5-digit zip (a zip+4 too), and no town or zip came in fields of their own; anything
 * else is left just as it was sent.
 */
export function splitStreet(address: LeadAddress): LeadAddress {
  if (!address.line1 || address.city || address.postal_code) return address;
  const parts = /^(.+?),\s*([^,]*\p{L}[^,]*?),\s*([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)(?:\s*,\s*(?:USA?|United States))?\s*$/iu.exec(address.line1);
  if (!parts) return address;
  const [, line1, city, state, zip] = parts;
  return { ...address, line1: line1!.trim(), city: city!.trim(), region: address.region ?? state!.toUpperCase(), postal_code: zip! };
}

/**
 * An estimate booked by the AI phone receptionist (Zapier's oe-wash-ai-booking): its own id starts
 * "ai-booking-". Not the lead source, which may hold the caller's "how did you hear about us" answer.
 * Its address is checked on the map while Zapier waits (routes/leadsInbound.ts).
 */
export const isAiBooking = (externalId: string | null | undefined) => Boolean(externalId?.startsWith("ai-booking-"));

/** A property's address on one line, leaving out what isn't there: "1243 Fisker Trace, Milton, GA 30004". */
export function oneLineAddress(a: { line1?: string | null; line2?: string | null; city?: string | null; region?: string | null; postal_code?: string | null }): string {
  const stateZip = [a.region, a.postal_code].filter(Boolean).join(" ");
  return [a.line1, a.line2, a.city, stateZip].map((part) => part?.trim()).filter(Boolean).join(", ");
}

/**
 * The town, state and zip in the address the US Census geocoder matched ("1243 FISKER TRCE,
 * MILTON, GA, 30004"), the town written in the usual way (Milton). Empty when it isn't laid out so.
 */
export function matchedAddressParts(formatted: string | null | undefined): { city?: string; region?: string; postal_code?: string } {
  const parts = (formatted ?? "").split(",").map((part) => part.trim());
  if (parts.length < 4) return {};
  const [city, state, zip] = parts.slice(-3);
  if (!/^[A-Za-z]{2}$/.test(state!) || !/^\d{5}(-\d{4})?$/.test(zip!) || !/\p{L}/u.test(city!)) return {};
  return { city: tidyPersonName(city) ?? city!, region: state!.toUpperCase(), postal_code: zip! };
}

/** What's added to an AI booking's details when the map doesn't know the street it heard. */
export const ADDRESS_NOT_FOUND_NOTE = "Address not found on the map: check the street spelling with the customer.";

/** How the note on a request starts when the map knows the street by another spelling. */
export const ADDRESS_SPELLING_NOTE_START = "The map spells this street";
/** The note on a request whose street the map knows by another spelling ("Burdett Court" on the map as "Burdette Ct"). */
export const addressSpellingNote = (onMap: string) => `${ADDRESS_SPELLING_NOTE_START} "${onMap}": check the spelling with the customer.`;

/** Street words written the US Postal Service's short way, so "Fisker Trace" and "FISKER TRCE" read the same. */
const STREET_TYPES: Record<string, string> = {
  alley: "aly", avenue: "ave", av: "ave", bend: "bnd", boulevard: "blvd", bluff: "blf", branch: "br", bridge: "brg", brook: "brk",
  center: "ctr", circle: "cir", commons: "cmns", cove: "cv", court: "ct", courts: "cts", creek: "crk", crescent: "cres", crest: "crst",
  crossing: "xing", drive: "dr", estates: "ests", expressway: "expy", extension: "ext", falls: "fls", ferry: "fry", field: "fld",
  fields: "flds", forest: "frst", fork: "frk", gardens: "gdns", glen: "gln", green: "grn", grove: "grv", harbor: "hbr", haven: "hvn",
  heights: "hts", highway: "hwy", hill: "hl", hills: "hls", hollow: "holw", junction: "jct", knoll: "knl", landing: "lndg",
  lake: "lk", lakes: "lks", lane: "ln", manor: "mnr", meadow: "mdw", meadows: "mdws", overlook: "ovlk", parkway: "pkwy", pkway: "pkwy", pky: "pkwy",
  place: "pl", plaza: "plz", point: "pt", pointe: "pt", ridge: "rdg", road: "rd", run: "run", springs: "spgs", spring: "spg",
  square: "sq", station: "sta", street: "st", summit: "smt", terrace: "ter", terr: "ter", trace: "trce", trail: "trl", tr: "trl",
  turnpike: "tpke", valley: "vly", view: "vw", village: "vlg", vista: "vis", walk: "walk", way: "way", path: "path", pass: "pass",
};
/** Words that aren't the street's own name in another spelling: "Saint", "Fort", "First". */
const NAME_WORDS: Record<string, string> = {
  saint: "st", fort: "ft", mount: "mt", mountain: "mtn", first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th",
  sixth: "6th", seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th",
};
const DIRECTIONS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest"]);
const UNIT = /^(apt|apartment|unit|suite|ste|lot|bldg|#)$/;
/** A numbered road ("Hwy 9", "GA-9", "US 19"): spelled too many ways to compare. Not a state and zip ("GA 30004"). */
const NUMBERED_ROAD = /\b(hwy|highway|route|rte|sr|us|ga|state road|county road|cr)\s*-?\s*\d{1,4}\b/;

const SHORT_TYPES = new Set(Object.values(STREET_TYPES));
const shortWord = (word: string) => NAME_WORDS[word] ?? STREET_TYPES[word] ?? word;

/**
 * A street, to compare: its name and its type. Lower case, no punctuation, house number or unit,
 * short words throughout ("Saint" st, "Springs" spgs, "First" 1st). The type is the first street-type
 * word after the name's first word, and the name is the words before it: "15745 Hickory Springs Dr"
 * is "hickory" + spgs, "Ridge Rd" is "rdg" + rd, "Burdette" is "burdette" with no type, and a line
 * that runs on into the town ("1243 Fisker Trace Milton GA") stops at its type. Directions (N,
 * South…) are left out, unless they're all the name there is ("North St").
 */
function streetParts(street: string): { name: string[]; type: string | null } {
  let words = street.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9#]+/g, " ").trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && /^\d+[a-z]?$/.test(words[0]!)) words.shift();
  words = words.filter((word, i) => !UNIT.test(word) && !(i > 0 && UNIT.test(words[i - 1]!)));
  const withoutDirections = words.filter((word) => !DIRECTIONS.has(word));
  const named = withoutDirections.length >= 2 ? withoutDirections : words;
  const short = named.map((word) => (DIRECTIONS.has(word) ? word[0]! : shortWord(word)));
  const at = short.findIndex((word, i) => i > 0 && SHORT_TYPES.has(word));
  return at < 0 ? { name: short, type: null } : { name: short.slice(0, at), type: short[at]! };
}

/** The street part of an address line: before the town, skipping an "Apt 4," part in front. */
function streetPart(line: string): string {
  const parts = line.split(",").map((part) => part.trim()).filter(Boolean);
  return parts.find((part) => !UNIT.test(part.toLowerCase().split(/[\s.]+/)[0] ?? "")) ?? "";
}

/**
 * Whether the street on file is the street the map matched, spelled the same: "1243 Fisker Trace"
 * and "FISKER TRCE" are; "15745 Burdett Court" and "BURDETTE CT" aren't, nor are "Fisker Drive" and
 * "FISKER TRCE". Its name counts, and its type when both say one (not its direction, house number
 * or unit; "McGinnis" and "MC GINNIS" are the same). True when either is missing or it's a numbered
 * road (Hwy 9 is GA-9): nothing to compare.
 */
export function sameStreet(onFile: string | null | undefined, onMap: string | null | undefined): boolean {
  const mineLine = streetPart(onFile ?? "").toLowerCase();
  const mapLine = (onMap ?? "").toLowerCase();
  if (NUMBERED_ROAD.test(mineLine) || NUMBERED_ROAD.test(mapLine)) return true;
  const mine = streetParts(mineLine);
  const map = streetParts(mapLine);
  if (!mine.name.length || !map.name.length) return true;
  // Another kind of street (Drive and Trace, Bend and Road) is another street; a type left off isn't.
  if (mine.type && map.type && mine.type !== map.type) return false;
  return mine.name.join("") === map.name.join("");
}

/** How many single-letter changes turn one word into the other. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/**
 * Whether the map's street looks like the street on file spelled another way ("Burdett" and
 * "Burdette", "Fisker" and "Fisher"), not another street altogether ("Zzyzzogle" and "Edinburgh"):
 * at most about one letter in four differs.
 */
export function streetsAlike(onFile: string | null | undefined, onMap: string | null | undefined): boolean {
  const mine = streetParts(streetPart(onFile ?? "").toLowerCase()).name.join("");
  const map = streetParts((onMap ?? "").toLowerCase()).name.join("");
  if (!mine || !map) return false;
  return editDistance(mine, map) <= Math.max(1, Math.floor(Math.max(mine.length, map.length) / 4));
}

/** The lead, read from what the other app sent; what's wrong with it in words otherwise. */
export function readInboundLead(body: unknown): { ok: true; lead: InboundLead } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send the lead as a JSON object of fields." };
  const entries = Object.entries(body as Record<string, unknown>);
  if (entries.length > 100) return { ok: false, error: "That's too many fields for one lead." };
  const found: Partial<Record<Role, unknown>> = {};
  const answers: Record<string, string> = {};
  for (const [key, value] of entries) {
    const role = ROLE_OF.get(spelling(key));
    if (role) {
      if (found[role] === undefined || found[role] === null || found[role] === "") found[role] = value;
      continue;
    }
    const v = text(value);
    if (v && Object.keys(answers).length < MAX_ANSWERS && key.length <= 100) answers[key] = v;
  }
  const brand = leadBrand(found.brand);
  if (!brand) return { ok: false, error: 'Say which brand the lead is for: "brand": "washing" or "lights".' };
  const first = tidyPersonName(text(found.first, 60));
  const last = tidyPersonName(text(found.last, 60));
  const spokenName = (tidyPersonName(found.full) ?? ([first, last].filter(Boolean).join(" ") || null))?.slice(0, 120) ?? null;
  const email = spokenEmail(found.email);
  const phoneRaw = text(found.phone, 30);
  const phone = phoneRaw && phoneRaw.replace(/\D/g, "").length >= 7 ? phoneRaw : null;
  if (!email && !phone) return { ok: false, error: "The lead needs a phone number or an email address." };
  const services = Array.isArray(found.services)
    ? found.services.map((s) => text(s, 100)).filter((s): s is string => Boolean(s))
    : (text(found.services) ?? "").split(/\s*[,;\n]\s*/).map((s) => s.trim().slice(0, 100)).filter(Boolean);
  const address = splitStreet({
    ...(text(found.street, 200) && { line1: text(found.street, 200)! }),
    ...(text(found.city, 100) && { city: text(found.city, 100)! }),
    ...(text(found.state, 50) && { region: text(found.state, 50)! }),
    ...(text(found.zip, 12) && { postal_code: text(found.zip, 12)! }),
  });
  return {
    ok: true,
    lead: {
      name: spokenName || email || phone || "Lead",
      spokenName,
      email,
      phone,
      address,
      brand,
      source: text(found.source, 60) ?? "Facebook",
      campaign: text(found.campaign, 200),
      adset: text(found.adset, 200),
      ad: text(found.ad, 200),
      form: text(found.form, 200),
      message: text(found.message, 4000),
      services: [...new Set(services)].slice(0, 20),
      externalId: text(found.external_id, 90),
      answers,
    },
  };
}

/** The request's title: what they want done, else "Facebook lead" (the source's). */
export function inboundLeadTitle(lead: Pick<InboundLead, "services" | "source">): string {
  const title = lead.services.length ? lead.services.join(", ") : `${lead.source} lead`;
  return title.length > 200 ? `${title.slice(0, 197)}...` : title;
}

/**
 * The request's details, as the office reads them: what they said, then which ad and form it came from.
 * Facebook's other questions aren't repeated here: they're the request's answers, which the request
 * page already lists one by one.
 */
export function inboundLeadDetails(lead: InboundLead): string {
  const lines: string[] = [];
  if (lead.services.length) lines.push(`Services: ${lead.services.join(", ")}`);
  if (lead.message) lines.push(lead.message);
  const from = [
    lead.campaign && `campaign "${lead.campaign}"`,
    lead.adset && `ad set "${lead.adset}"`,
    lead.ad && `ad "${lead.ad}"`,
    lead.form && `form "${lead.form}"`,
  ].filter(Boolean);
  lines.push(`Came in from ${lead.source}${from.length ? `: ${from.join(", ")}` : ""}.`);
  if (lead.externalId) lines.push(`${lead.source} lead ID: ${lead.externalId}`);
  return lines.join("\n").slice(0, 8000);
}

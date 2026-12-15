/**
 * Leads sent in by another app: Facebook Lead Ads through Zapier, one Zap per brand. Settings →
 * Online booking → Lead key. Made like the nightly import and backup keys (routes/cfGhlImport.ts,
 * routes/backupKey.ts), in a table of its own (lead_keys, 202612010011001_lead_keys.sql).
 *
 *   POST   /api/leads/inbound      with the key ("Authorization: Bearer oel_…") and the lead as JSON:
 *                                  first_name, last_name or full_name, phone, email, street, city,
 *                                  zip, brand ("washing" or "lights", required), source ("Facebook"
 *                                  when not sent), campaign, ad set, ad and form names, message,
 *                                  services, external_id (Facebook's lead id, or the AI call's own id),
 *                                  email read out on a call ("ava at gmail dot com"). Field names are read
 *                                  loosely (core/leads.ts), and any other field comes along as an
 *                                  answer. Returns {request_id, client_id, duplicate, reference}: the
 *                                  same external_id again makes nothing and returns the first one.
 *                                  An AI phone booking (external_id "ai-booking-…") also gets back
 *                                  address_check, address_on_file and client_name (see below).
 *   GET    /api/leads/key          whether the business has a lead key, its last 4 characters, when it was last used
 *   POST   /api/leads/key          a new key (any old one stops working), shown this once
 *   DELETE /api/leads/key          turns the key off
 *
 * A lead comes in as a booking form's request does (routes/public.ts): its client found by phone,
 * then email, or a new lead (public.inbound_lead), a request in the brand's Inbound stage, and then
 * what follows any new online request: the automations run (so "Tell the office about new online
 * requests" tells the office, when it's on), a draft quote when the business has them made, and the
 * address looked up on the map. Anything said to the customer goes the usual way, through the
 * automations, which keep to Settings → Sending and to which rules are on.
 *
 * The AI phone receptionist's calls come in here too (Zapier, "source": "AI receptionist"). A caller
 * on a number a client already has, giving another person's name (a test call from the owner's
 * cell, a spouse, a tenant), isn't filed as that client any more: someone of the same family name
 * is added as a contact on that client and named on the request, anyone else is a new client of
 * their own with the name they gave, so a quote can go straight to them (public.inbound_lead,
 * 202612140006001_inbound_lead_caller_name.sql). An email sent along fills in a client's email
 * when they have none; one they have is never changed.
 *
 * An estimate the AI receptionist booked (external_id "ai-booking-…", Zapier's oe-wash-ai-booking)
 * has its address checked on the map while Zapier waits, because a street misheard on the phone
 * otherwise goes unnoticed until someone drives out. The reply then says, for Zapier to use:
 *   address_check    "found" (the map knows the street, and the property has its spot when the map knows the house), "different"
 *                    (the map knows the street by another spelling, "Burdett Court" as "Burdette Ct":
 *                    the property has its spot, and the request's details say to check the
 *                    spelling with the customer), "not_found" (it doesn't, and the property has a
 *                    town or zip: the request's details say to check the spelling with the
 *                    customer), or "unknown" (no address, or the map didn't answer in time; the
 *                    lookup then carries on in the background, as for any other lead)
 *   address_on_map   with "different": the house number and street as the map spells them
 *                    ("15745 Burdette Ct"); null otherwise
 *   address_on_file  the property's address on one line as saved, with any town, state or zip the
 *                    map filled in; null when the request has no property
 *   client_name      the client's name as saved
 * Other leads are looked up in the background as before, and their reply is unchanged. The key only adds leads:
 * it reads nothing, and is never accepted anywhere else. Only its SHA-256 hash is kept. Owners and
 * admins make it and turn it off.
 */
import { ADMINS } from "@crewtavo/core";
import { ADDRESS_NOT_FOUND_NOTE, ADDRESS_SPELLING_NOTE_START, addressSpellingNote, inboundLeadDetails, inboundLeadTitle, isAiBooking, matchedAddressParts, oneLineAddress, readInboundLead, sameStreet, streetsAlike } from "@crewtavo/core/leads";
import type { Context } from "hono";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { bearerToken, requireCompany, requireUser } from "../lib/auth";
import { kickAutomations, runInBackground } from "../lib/background";
import { toBase64Url } from "../lib/crypto";
import { asJson, dbError, HttpError } from "../lib/http";
import { allow } from "../lib/limit";
import { reportError } from "../lib/monitoring";
import { sha256Hex } from "../lib/recovery";
import { adminClient, type Db } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import { findStreet, lookUpAddress, type GeocodeResult } from "../services/external";
import { addressOf, saveLocation } from "../services/properties";
import { draftArrivedRequest } from "../services/quoteDrafts";
import { geocodeLater } from "./public";

export const leadsInbound = new Hono<AppEnv>();

/** What a lead key starts with, so it's told from the import and backup keys at a glance. */
export const LEAD_KEY_PREFIX = "oel_";
/** Wrong keys an address may try in an hour. A right key is never held up by this. */
const WRONG_KEYS_PER_HOUR = 30;
/** Leads a business may take in an hour: far past a busy ad, and a stop to a Zap gone wrong. */
const LEADS_PER_HOUR = 300;

/**
 * How long an AI booking's address lookup is waited for before replying. Zapier's call gives up at
 * 15 seconds, and the free Census geocoder usually answers in one or two.
 */
export const ADDRESS_CHECK_MS = 6000;

const isLeadKey = (token: string | null): token is string => Boolean(token?.startsWith(LEAD_KEY_PREFIX));

/** Only the business's lead key: a sign-in, another key or a wrong key is refused. */
const withLeadKey = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!isLeadKey(token)) throw new HttpError(401, "This needs the business's lead key (Authorization: Bearer oel_…). Make one in Settings → Online booking.");
  const { data, error } = await adminClient(c.env).from("lead_keys").select("id, company_id").eq("key_hash", await sha256Hex(token)).maybeSingle();
  if (error) throw dbError(error);
  if (!data) {
    if (!(await allow(c.env, `lead-key:${clientIp(c)}`, WRONG_KEYS_PER_HOUR, 3600))) throw new HttpError(429, "Too many tries. Wait an hour and try again.");
    throw new HttpError(401, "That lead key isn't right, or it was turned off. Make a new one in Settings → Online booking.");
  }
  c.set("companyId", data.company_id);
  c.set("userId", "");
  c.set("leadKeyId", data.id);
  await next();
});

leadsInbound.post("/leads/inbound", withLeadKey, async (c) => {
  const companyId = c.var.companyId;
  if (!(await allow(c.env, `lead-inbound:${companyId}`, LEADS_PER_HOUR, 3600))) throw new HttpError(429, "That's a lot of leads this hour. Wait a while and try again.");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, "Send the lead as JSON (in Zapier: Webhooks by Zapier, POST, payload type json).");
  }
  const read = readInboundLead(body);
  if (!read.ok) throw new HttpError(400, read.error);
  const lead = read.lead;
  const admin = adminClient(c.env);
  const { data, error } = await admin.rpc("inbound_lead", {
    p_company: companyId,
    // The name the person gave, or none: with none, a new client is called by their email or phone.
    p_name: lead.spokenName ?? "",
    p_email: lead.email ?? undefined,
    p_phone: lead.phone ?? undefined,
    p_address: asJson(lead.address),
    p_brand: lead.brand,
    p_lead_source: lead.source,
    p_title: inboundLeadTitle(lead),
    p_details: inboundLeadDetails(lead),
    p_answers: asJson(lead.answers),
    p_external_id: lead.externalId ?? undefined,
  });
  if (error) throw dbError(error);
  const made = data as { request_id: string; client_id: string; property_id: string | null; number: number | null; duplicate: boolean; new_property: boolean };
  await admin.from("lead_keys").update({ last_used_at: new Date().toISOString() }).eq("id", c.var.leadKeyId!);
  const aiBooking = isAiBooking(lead.externalId);
  if (made.duplicate) {
    const reply = { request_id: made.request_id, client_id: made.client_id, duplicate: true, reference: made.number };
    // Zapier trying the same booking again: what's on file, without looking it up again.
    return c.json(aiBooking ? { ...reply, ...(await bookingReply(admin, companyId, made.client_id, made.property_id, made.request_id, null).catch(quietly(NOTHING_ON_FILE))) } : reply);
  }
  // What a new online request sets going (routes/public.ts): the map, the automations, a draft quote.
  // An AI booking's address is looked up first, so a note that it wasn't found is in the details
  // before the automations tell the office about the request.
  // The request is made by now, so a hitch here mustn't fail the reply (Zapier would only send it again).
  const checked = aiBooking && made.property_id ? await checkAddress(c, companyId, made.property_id, made.request_id).catch(quietly("unknown" as const)) : null;
  if (!aiBooking && made.new_property && made.property_id && lead.address.line1) geocodeLater(c, made.property_id, { line1: lead.address.line1, city: lead.address.city, postal_code: lead.address.postal_code });
  kickAutomations(c, companyId);
  runInBackground(c, draftArrivedRequest(c.env, companyId, made.request_id));
  const reply = { request_id: made.request_id, client_id: made.client_id, duplicate: false, reference: made.number };
  return c.json(aiBooking ? { ...reply, ...(await bookingReply(admin, companyId, made.client_id, made.property_id, made.request_id, checked).catch(quietly(NOTHING_ON_FILE))) } : reply, 201);
});

// ---------------------------------------------------------------------------------------------
// An AI booking's address, checked on the map
// ---------------------------------------------------------------------------------------------

type AddressCheck = "found" | "different" | "not_found" | "unknown";
const NOTHING_ON_FILE = { address_check: "unknown" as AddressCheck, address_on_file: null as string | null, address_on_map: null as string | null, client_name: null as string | null };

/** A street the map spelled in capitals ("BURDETTE CT") as it's written on a letter ("Burdette Ct"). */
const letterCase = (street: string) => (street === street.toUpperCase() ? street.toLowerCase().replace(/\b\p{L}/gu, (ch) => ch.toUpperCase()) : street);

/** The house number and street as the map spells them: the number on file, the map's street. */
function mapSpelling(line1: string, street: string) {
  const number = line1.trim().match(/^\d+[A-Za-z]?(-\d+)?(?=\s)/)?.[0];
  return [number, letterCase(street.trim())].filter(Boolean).join(" ");
}

/** A hitch after the request was made: reported, and the reply goes out with this instead. */
const quietly = <T>(instead: T) => (error: unknown): T => {
  console.error("AI booking address check failed", error);
  reportError(error, { background: true });
  return instead;
};
const PROPERTY_FIELDS = "id, line1, line2, city, region, postal_code, country, lat, lng";
type PropertyRow = { id: string; line1: string | null; line2: string | null; city: string | null; region: string | null; postal_code: string | null; country: string | null; lat: number | null; lng: number | null };

/**
 * Whether a word (a town, a state, a zip) is already written in the street line after its first
 * comma ("1243 Fisker Trace, Milton, GA"), so it isn't added a second time. Only after the comma:
 * a street named after its town ("12 Roswell Rd" in Roswell, "9 GA-9") still gets the town filled in.
 */
const words = (text: string) => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
const alreadyIn = (line1: string, value: string) => {
  const comma = line1.indexOf(",");
  return comma >= 0 && words(line1.slice(comma + 1)).includes(words(value));
};
/**
 * A street line with no comma that already carries the rest of the address ("1243 Fisker Trace
 * Milton GA 30004": the matched zip in it, or ending with the matched town and state): nothing is
 * filled in, or it would read "… Milton GA 30004, Milton, GA 30004".
 */
const wholeAddressIn = (line1: string, matched: { city?: string; region?: string; postal_code?: string }) => {
  if (line1.includes(",")) return false;
  const all = words(line1);
  if (matched.postal_code && all.includes(words(matched.postal_code))) return true;
  return Boolean(matched.city && matched.region && all.endsWith(words(`${matched.city} ${matched.region}`)));
};

/**
 * Looks the AI booking's property up on the map, waiting at most ADDRESS_CHECK_MS. Found: its spot is
 * saved, and a town, state or zip it's missing is filled in from what the map matched (an address
 * already stored is never changed). Not found: a line goes on the request's details for the office, when the
 * property has a town or zip; with only a street, the map not knowing it says little, so it's unknown.
 * A property already on the map (a returning client's) isn't asked about again. When the map hasn't
 * answered in time, the same lookup finishes in the background and does the same then.
 */
async function checkAddress(c: Context<AppEnv>, companyId: string, propertyId: string, requestId: string): Promise<AddressCheck> {
  const admin = adminClient(c.env);
  const { data, error } = await admin.from("properties").select(PROPERTY_FIELDS).eq("id", propertyId).eq("company_id", companyId).maybeSingle();
  if (error) throw dbError(error);
  const property = data as PropertyRow | null;
  if (!property) return "unknown";
  if (property.lat != null && property.lng != null) return "found";
  const { address, abroad } = addressOf(property);
  if (address.replace(/\s+/g, " ").trim().length < 5) return "unknown";

  const line1 = property.line1 ?? "";
  const notFound = async (): Promise<AddressCheck> => {
    // A street alone (no town or zip) is too little to say the map doesn't know it.
    if (!property.city?.trim() && !property.postal_code?.trim()) return "unknown";
    await noteOnRequest(admin, requestId, ADDRESS_NOT_FOUND_NOTE);
    return "not_found";
  };
  /** Keeps where the house is, and fills in a town, state or zip the property is missing. */
  const keep = async (spot: GeocodeResult) => {
    await saveLocation(admin, propertyId, spot);
    const matched = matchedAddressParts(spot.formatted);
    const fill: { city?: string; region?: string; postal_code?: string } = {};
    if (!wholeAddressIn(line1, matched)) for (const field of ["city", "region", "postal_code"] as const) {
      const value = matched[field];
      if (!property[field] && value && !alreadyIn(line1, value)) fill[field] = value;
    }
    if (Object.keys(fill).length) {
      const { error: fillError } = await admin.from("properties").update(fill).eq("id", propertyId);
      if (fillError) throw dbError(fillError);
    }
  };
  const apply = async (found: Awaited<ReturnType<typeof findStreet>>): Promise<AddressCheck> => {
    if (found === "failed") return "unknown";
    if (found === "none") return notFound();
    const { street, spot } = found;
    if (!street || sameStreet(line1, street)) {
      if (spot) await keep(spot);
      return "found";
    }
    // The map puts a misspelled street right without saying so. A street spelled nearly the same is
    // the caller's street spelled another way; anything else is another street, so not this one.
    if (!streetsAlike(line1, street)) return notFound();
    if (spot) await keep(spot);
    await noteOnRequest(admin, requestId, addressSpellingNote(mapSpelling(line1, street)));
    return "different";
  };

  // Abroad: only whether the map knows the place, as for any other lead.
  const lookup = abroad
    ? lookUpAddress(address, { world: true }).then((hit): Awaited<ReturnType<typeof findStreet>> => (typeof hit === "string" ? hit : { street: "", spot: hit }))
    : findStreet({ query: address, number: houseNumber(line1), state: property.region ?? matchedState(line1) });
  const safe = lookup.catch((): "failed" => "failed");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((done) => (timer = setTimeout(() => done("late"), ADDRESS_CHECK_MS)));
  const found = await Promise.race([safe, late]);
  clearTimeout(timer);
  if (found === "late") {
    runInBackground(c, safe.then(apply));
    return "unknown";
  }
  return apply(found);
}

/** The house number at the start of a street line ("15745 Burdett Court" -> "15745"). */
const houseNumber = (line1: string) => line1.trim().match(/^\d+[A-Za-z]?(?=[\s,])/)?.[0] ?? null;
/** A state written in the street line ("1243 Fisker Trace, Milton, GA 30004" -> "GA"). */
const matchedState = (line1: string) => line1.match(/,\s*([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/)?.[1]?.toUpperCase() ?? null;

/** A line added at the end of a request's details. */
async function noteOnRequest(admin: Db, requestId: string, note: string) {
  const { data, error } = await admin.from("requests").select("details").eq("id", requestId).maybeSingle();
  if (error) throw dbError(error);
  const details = (data as { details: string | null } | null)?.details ?? "";
  if (details.includes(note)) return;
  const { error: saveError } = await admin.from("requests").update({ details: details ? `${details.slice(0, 8000 - note.length - 1)}\n${note}` : note }).eq("id", requestId);
  if (saveError) throw dbError(saveError);
}

/**
 * What an AI booking's reply adds: the address check, the address as saved, and the client's name as
 * saved. With no check just made (the same booking sent again), it says what's on file: found when
 * the property is on the map, not found when the request already carries the note.
 */
async function bookingReply(admin: Db, companyId: string, clientId: string, propertyId: string | null, requestId: string, checked: AddressCheck | null) {
  const [{ data: client, error: clientError }, { data: property, error: propertyError }] = await Promise.all([
    admin.from("clients").select("display_name").eq("id", clientId).eq("company_id", companyId).maybeSingle(),
    propertyId ? admin.from("properties").select(PROPERTY_FIELDS).eq("id", propertyId).eq("company_id", companyId).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (clientError) throw dbError(clientError);
  if (propertyError) throw dbError(propertyError);
  const saved = property as PropertyRow | null;
  const located = saved?.lat != null && saved?.lng != null;
  let check: AddressCheck = checked ?? (located ? "found" : "unknown");
  let onMap: string | null = null;
  if (saved && (check === "different" || !checked)) {
    const { data: request, error: requestError } = await admin.from("requests").select("details").eq("id", requestId).eq("company_id", companyId).maybeSingle();
    if (requestError) throw dbError(requestError);
    const details = (request as { details: string | null } | null)?.details ?? "";
    // The map's spelling, from the note the check left ("The map spells this street "…": …").
    const spelled = details.split("\n").find((line) => line.startsWith(ADDRESS_SPELLING_NOTE_START))?.match(/"([^"]+)"/)?.[1] ?? null;
    if (check === "different" || (!checked && spelled)) {
      check = "different";
      onMap = spelled;
    } else if (!checked && !located && details.includes(ADDRESS_NOT_FOUND_NOTE)) check = "not_found";
  }
  return {
    address_check: check,
    address_on_file: saved ? oneLineAddress(saved) || null : null,
    address_on_map: onMap,
    client_name: (client as { display_name: string | null } | null)?.display_name ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// The key itself (owners' and admins')
// ---------------------------------------------------------------------------------------------

leadsInbound.get("/leads/key", requireUser, requireCompany(ADMINS), async (c) => {
  const { data, error } = await adminClient(c.env).from("lead_keys").select("hint, created_at, last_used_at").eq("company_id", c.var.companyId).maybeSingle();
  if (error) throw dbError(error);
  return c.json({ key: data ? { hint: data.hint, created_at: data.created_at, last_used_at: data.last_used_at } : null });
});

leadsInbound.post("/leads/key", requireUser, requireCompany(ADMINS), async (c) => {
  const key = LEAD_KEY_PREFIX + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const row = { company_id: c.var.companyId, key_hash: await sha256Hex(key), hint: key.slice(-4), created_by: c.var.userId, created_at: new Date().toISOString(), last_used_at: null };
  const { error } = await adminClient(c.env).from("lead_keys").upsert(row, { onConflict: "company_id" });
  if (error) throw dbError(error);
  return c.json({ key, hint: row.hint, created_at: row.created_at }, 201);
});

leadsInbound.delete("/leads/key", requireUser, requireCompany(ADMINS), async (c) => {
  const { error } = await adminClient(c.env).from("lead_keys").delete().eq("company_id", c.var.companyId);
  if (error) throw dbError(error);
  return c.json({ ok: true });
});

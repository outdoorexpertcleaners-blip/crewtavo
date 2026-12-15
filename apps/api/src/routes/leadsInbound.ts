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
 *                                  answer. Returns {request_id, client_id, duplicate}: the same
 *                                  external_id again makes nothing and returns the first one.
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
 * when they have none; one they have is never changed. The key only adds leads:
 * it reads nothing, and is never accepted anywhere else. Only its SHA-256 hash is kept. Owners and
 * admins make it and turn it off.
 */
import { ADMINS } from "@crewtavo/core";
import { inboundLeadDetails, inboundLeadTitle, readInboundLead } from "@crewtavo/core/leads";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { bearerToken, requireCompany, requireUser } from "../lib/auth";
import { kickAutomations, runInBackground } from "../lib/background";
import { toBase64Url } from "../lib/crypto";
import { asJson, dbError, HttpError } from "../lib/http";
import { allow } from "../lib/limit";
import { sha256Hex } from "../lib/recovery";
import { adminClient } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import { draftArrivedRequest } from "../services/quoteDrafts";
import { geocodeLater } from "./public";

export const leadsInbound = new Hono<AppEnv>();

/** What a lead key starts with, so it's told from the import and backup keys at a glance. */
export const LEAD_KEY_PREFIX = "oel_";
/** Wrong keys an address may try in an hour. A right key is never held up by this. */
const WRONG_KEYS_PER_HOUR = 30;
/** Leads a business may take in an hour: far past a busy ad, and a stop to a Zap gone wrong. */
const LEADS_PER_HOUR = 300;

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
  if (made.duplicate) return c.json({ request_id: made.request_id, client_id: made.client_id, duplicate: true, reference: made.number });
  // What a new online request sets going (routes/public.ts): the map, the automations, a draft quote.
  if (made.new_property && made.property_id && lead.address.line1) geocodeLater(c, made.property_id, { line1: lead.address.line1, city: lead.address.city, postal_code: lead.address.postal_code });
  kickAutomations(c, companyId);
  runInBackground(c, draftArrivedRequest(c.env, companyId, made.request_id));
  return c.json({ request_id: made.request_id, client_id: made.client_id, duplicate: false, reference: made.number }, 201);
});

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

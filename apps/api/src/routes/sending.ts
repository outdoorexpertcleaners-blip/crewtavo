/**
 * Settings → Sending (core/sending.ts, lib/sending.ts): each brand in test or live, and the test
 * list of email addresses and phone numbers that always get the app's messages.
 *
 * Everyone on the team can see whether a brand is in test mode (the banner across the app says so);
 * only owners and admins see the lists and change anything. Switching a brand live takes a second,
 * deliberate yes (`confirm_live`), after the page has said what will start going out. On the test
 * site (SENDING_LOCK=test) nothing can be switched live at all.
 */
import { ADMINS, STAFF } from "@crewtavo/core";
import { normalizeEmail, parseTestEmails, parseTestPhones, SENDING_BRANDS, SENDING_LOCKED_REASON, sendingBrandName, type SendingSettings } from "@crewtavo/core/sending";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { HttpError, readJson } from "../lib/http";
import { phoneE164 } from "@crewtavo/core/phone";
import { companySending, companyTeam, saveSending, serverLocked, type SendingPatch } from "../lib/sending";
import { adminClient } from "../lib/supabase";

export const sending = new Hono<AppEnv>();

const list = z.union([z.string().max(4000), z.array(z.string().max(200)).max(40)]);
const parsed = (parse: (input: string | string[]) => string[], input: string | string[]) => {
  try {
    return parse(input);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
};

/** What going live would start sending: the automations and follow-up sequences that are on. */
async function goingOut(env: Env, companyId: string) {
  const admin = adminClient(env);
  const [rules, sequences, campaigns] = await Promise.all([
    admin.from("automation_rules").select("name, actions").eq("company_id", companyId).eq("enabled", true),
    admin.from("sequences").select("name, brand").eq("company_id", companyId).eq("enabled", true),
    admin.from("campaigns").select("name").eq("company_id", companyId).eq("status", "scheduled"),
  ]);
  const ways = (actions: unknown) => {
    const types = Array.isArray(actions) ? actions.map((a) => (a && typeof a === "object" ? (a as { type?: unknown }).type : null)) : [];
    return [types.includes("send_email") && "email", types.includes("send_sms") && "text"].filter((w): w is string => Boolean(w));
  };
  return {
    automations: (rules.data ?? []).flatMap((r) => (ways(r.actions).length ? [{ name: r.name, by: ways(r.actions) }] : [])),
    sequences: (sequences.data ?? []).map((s) => ({ name: s.name, brand: s.brand === "washing" || s.brand === "lights" ? s.brand : null })),
    campaigns: (campaigns.data ?? []).map((c) => ({ name: c.name })),
  };
}

/**
 * Who counts as the team for the lock (lib/sending.ts companyTeam), as the page lists it: so the owner
 * sees every address and number that always gets messages, a phone a teammate typed on their own
 * profile included.
 */
async function teamShown(env: Env, companyId: string) {
  const team = await companyTeam(env, companyId);
  const unique = (list: readonly string[], norm: (s: string) => string) => [...new Set(list.map(norm).filter(Boolean))];
  return { emails: unique(team.emails, normalizeEmail), phones: unique(team.phones, (p) => phoneE164(p) ?? "") };
}

/** The settings as the page shows them: the lists only for owners and admins. */
async function shown(env: Env, companyId: string, role: string, settings?: SendingSettings) {
  const s = settings ?? (await companySending(env, companyId));
  const admin = (ADMINS as readonly string[]).includes(role);
  return {
    washing: s.washing,
    lights: s.lights,
    locked: serverLocked(env),
    ...(admin ? { test_emails: s.test_emails, test_phones: s.test_phones, going_out: await goingOut(env, companyId), team: await teamShown(env, companyId) } : {}),
  };
}

sending.get("/settings/sending", requireUser, requireCompany(STAFF), async (c) => c.json(await shown(c.env, c.var.companyId, c.var.role)));

sending.put("/settings/sending", requireUser, requireCompany(ADMINS, "settings"), async (c) => {
  const body = await readJson(
    c,
    z.object({
      washing: z.enum(["test", "live"]).optional(),
      lights: z.enum(["test", "live"]).optional(),
      test_emails: list.optional(),
      test_phones: list.optional(),
      // The second yes for switching a brand live, after the page said what will go out.
      confirm_live: z.boolean().optional(),
    }),
  );
  const before = await companySending(c.env, c.var.companyId);
  const goingLive = SENDING_BRANDS.filter((b) => body[b] === "live" && before[b] !== "live");
  if (serverLocked(c.env) && SENDING_BRANDS.some((b) => body[b] === "live")) throw new HttpError(403, SENDING_LOCKED_REASON);
  if (goingLive.length && body.confirm_live !== true) {
    throw new HttpError(400, `Confirm that ${goingLive.map((b) => sendingBrandName(b).toLowerCase()).join(" and ")} should start texting and emailing customers.`);
  }
  const patch: SendingPatch = {};
  for (const b of SENDING_BRANDS) if (body[b]) patch[b] = body[b];
  if (body.test_emails !== undefined) patch.test_emails = parsed(parseTestEmails, body.test_emails);
  if (body.test_phones !== undefined) patch.test_phones = parsed(parseTestPhones, body.test_phones);
  const after = await saveSending(c.env, c.var.companyId, patch, c.var.userId);
  // On the record: who switched a brand live or back to test.
  const switched = SENDING_BRANDS.filter((b) => before[b] !== after[b]);
  if (switched.length) {
    const summary = switched.map((b) => `${sendingBrandName(b)} ${after[b] === "live" ? "switched live: texts and emails go to customers" : "switched back to test mode"}`).join("; ");
    const { error } = await adminClient(c.env).from("activity").insert({ company_id: c.var.companyId, actor_id: c.var.userId, verb: "company.sending", subject_type: "company", summary, data: { washing: after.washing, lights: after.lights } });
    if (error) console.error(`Couldn't record the sending switch: ${error.message}`);
  }
  return c.json(await shown(c.env, c.var.companyId, c.var.role, after));
});

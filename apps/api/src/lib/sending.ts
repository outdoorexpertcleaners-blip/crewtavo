/**
 * Safety locks on texts and emails (Settings → Sending, core/sending.ts): what's saved for a company,
 * who its team is, and whether a message may go. lib/notify.ts asks before every email and text a
 * company sends, whichever way it would go (a mailbox, Resend, Mailpit, Quo or Twilio), and the
 * Quo webhook asks before keeping a text that came in.
 *
 * Read with the server's key and cached, as the mailbox and Quo are (a campaign sends many at once):
 * a minute while every brand is in test, a few seconds once one is live (LIVE_CACHE_MS), so switching
 * back to test reaches every server and worker within seconds. Saving the settings forgets the cache
 * (forgetSending), so a switch takes at once on this server. When the settings can't be read, every brand counts as in test mode: the safe way to
 * be wrong.
 */
import { sendingDecision, sendingLocked, sendingSettings, type SendingDecision, type SendingMessage, type SendingSettings, type SendingTeam } from "@crewtavo/core/sending";
import type { Env } from "../env";
import { reportError } from "./monitoring";
import { adminClient } from "./supabase";

const CACHE_MS = 60_000;
/**
 * Settings with a brand live are kept only a few seconds: another server or the background worker
 * would otherwise keep sending to customers for up to a minute after the owner switched back to test
 * (forgetSending only clears this process). Being stale in the test direction only holds a message,
 * so all-test settings keep the full minute.
 */
const LIVE_CACHE_MS = 5_000;
const settingsCache = new Map<string, { at: number; value: SendingSettings }>();
const teamCache = new Map<string, { at: number; value: SendingTeam }>();

/** Whether this server keeps every brand in test mode for good (SENDING_LOCK=test: the test site). */
export const serverLocked = (env: Pick<Env, "SENDING_LOCK">) => sendingLocked(env.SENDING_LOCK);

/** Forget what's cached for a company: its settings were just saved, or its team changed. */
export function forgetSending(companyId?: string) {
  if (!companyId) {
    settingsCache.clear();
    teamCache.clear();
    return;
  }
  settingsCache.delete(companyId);
  teamCache.delete(companyId);
}

/** The company's sending settings, with the server's lock applied. Test mode for both brands when they can't be read. */
export async function companySending(env: Env, companyId: string): Promise<SendingSettings> {
  const hit = settingsCache.get(companyId);
  if (hit && Date.now() - hit.at < (hit.value.washing === "live" || hit.value.lights === "live" ? LIVE_CACHE_MS : CACHE_MS)) return hit.value;
  const locked = serverLocked(env);
  try {
    const { data, error } = await adminClient(env).from("companies").select("settings").eq("id", companyId).maybeSingle();
    if (error) throw new Error(error.message);
    const raw = (data?.settings as Record<string, unknown> | null | undefined)?.sending;
    const value = sendingSettings(raw, { locked });
    settingsCache.set(companyId, { at: Date.now(), value });
    return value;
  } catch (error) {
    reportError(new Error(`Couldn't read the sending settings, so everything is held: ${(error as Error).message}`), { feature: "sending" });
    // Not cached: the next message tries again.
    return sendingSettings(null, { locked });
  }
}

/** Forget who the team is, so someone just invited gets their invite at once. */
export const forgetTeam = (companyId: string) => teamCache.delete(companyId);

/**
 * The team's email addresses and phone numbers: everyone with an active sign-in to the business
 * (owners, office, crew, and a sub given a sign-in, at their profile and at the sub's record, where
 * their sign-in codes and job offers go), including someone invited who hasn't signed in yet (an
 * invite is an active membership until they do), and the business's own email and phone (Settings →
 * Company), where the office's own alerts often go. Empty when it can't be read.
 */
export async function companyTeam(env: Env, companyId: string): Promise<SendingTeam> {
  const hit = teamCache.get(companyId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  try {
    const admin = adminClient(env);
    const [{ data: members, error }, { data: company, error: companyError }] = await Promise.all([
      admin.from("memberships").select("user_id, subcontractor_id").eq("company_id", companyId).eq("active", true),
      admin.from("companies").select("email, phone").eq("id", companyId).maybeSingle(),
    ]);
    if (error) throw new Error(error.message);
    if (companyError) throw new Error(companyError.message);
    const ids = (members ?? []).map((m) => m.user_id).filter(Boolean);
    const value: { emails: string[]; phones: string[] } = { emails: [company?.email ?? ""].filter(Boolean), phones: [company?.phone ?? ""].filter(Boolean) };
    if (ids.length) {
      const { data: people, error: peopleError } = await admin.from("profiles").select("email, phone").in("user_id", ids);
      if (peopleError) throw new Error(peopleError.message);
      value.emails.push(...(people ?? []).map((p) => p.email ?? "").filter(Boolean));
      value.phones.push(...(people ?? []).map((p) => p.phone ?? "").filter(Boolean));
    }
    const subIds = (members ?? []).map((m) => m.subcontractor_id).filter((id): id is string => Boolean(id));
    if (subIds.length) {
      const { data: subs, error: subsError } = await admin.from("subcontractors").select("email, phone").eq("company_id", companyId).in("id", subIds);
      if (subsError) throw new Error(subsError.message);
      value.emails.push(...(subs ?? []).map((p) => p.email ?? "").filter(Boolean));
      value.phones.push(...(subs ?? []).map((p) => p.phone ?? "").filter(Boolean));
    }
    teamCache.set(companyId, { at: Date.now(), value });
    return value;
  } catch (error) {
    reportError(new Error(`Couldn't read the team for the sending check: ${(error as Error).message}`), { feature: "sending" });
    return { emails: [], phones: [] };
  }
}

/**
 * May the company send this message? The settings first; the team only when the settings alone would
 * hold it (most messages, once a brand is live, need no second look).
 */
export async function sendingAllowed(env: Env, companyId: string, message: SendingMessage): Promise<SendingDecision> {
  const settings = await companySending(env, companyId);
  const first = sendingDecision(settings, message);
  if (first.allowed) return first;
  return sendingDecision(settings, message, await companyTeam(env, companyId));
}

/** "j***@example.com", "***0101": enough to tell in a log which message was held, without the whole address. */
export function maskRecipient(to: string): string {
  const at = to.indexOf("@");
  if (at > 0) return `${to[0]}***${to.slice(at)}`;
  const digits = to.replace(/\D/g, "");
  return digits.length >= 4 ? `***${digits.slice(-4)}` : "***";
}

/** A held message, in the server's log: which company, which way, which brand, and to whom (masked). */
export function logHeld(companyId: string, message: SendingMessage) {
  console.info(`Held ${message.channel === "email" ? "an email" : "a text"} (${message.brand ?? "no brand"}) for company ${companyId} to ${maskRecipient(message.to ?? "")}: test mode.`);
}

/** A change to the sending settings: only the parts given change. */
export type SendingPatch = Partial<Pick<SendingSettings, "washing" | "lights" | "test_emails" | "test_phones">>;

/**
 * Saves a change to companies.settings.sending with the server's key, through set_sending_settings
 * (people signed in can't change it any other way: the database's sending_settings_guard keeps it as
 * it was), and forgets the cache. Returns the settings as they are now. The caller checks who may,
 * and the server's lock.
 */
export async function saveSending(env: Env, companyId: string, patch: SendingPatch, by: string | null): Promise<SendingSettings> {
  const { error } = await adminClient(env).rpc("set_sending_settings", {
    p_company: companyId,
    p_sending: { ...patch, changed_at: new Date().toISOString(), changed_by: by },
  });
  if (error) throw new Error(error.message);
  forgetSending(companyId);
  return companySending(env, companyId);
}

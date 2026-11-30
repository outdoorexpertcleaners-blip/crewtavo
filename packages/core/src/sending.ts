/**
 * Safety locks on texts and emails to people outside the team (Settings → Sending).
 *
 * Each brand (washing, lights) is in "test" or "live". Until the owner switches a brand live, the app
 * texts and emails only:
 *   - the test list (test_emails, test_phones), and
 *   - the team: anyone with a sign-in to the business (or an invite waiting to be accepted).
 * Everything else is held: not sent, and not counted as email or texts failing.
 *
 * A message about one brand goes when that brand is live. A message about no brand in particular (a
 * campaign, a booking form, a sign-in code) could be about either, so it goes only when both are.
 * Anything missing or unreadable counts as "test": the safe way to be wrong.
 *
 * The server can lock a whole site in test mode (SENDING_LOCK=test, apps/api env.ts): the test site
 * then can never go live, whatever is saved.
 *
 * This file is the policy alone, with no database: lib/sending.ts in the API reads the settings and
 * the team, and lib/notify.ts asks it before every email and text.
 */
import { phoneE164 } from "./phone";
import type { Brand } from "./pipeline";
import { phoneMatchKey } from "./recipients";

export type SendingMode = "test" | "live";

/** Kept in companies.settings.sending. Only the server writes it (routes/sending.ts). */
export interface SendingSettings {
  washing: SendingMode;
  lights: SendingMode;
  /** Email addresses that always get the app's emails, lowercase. */
  test_emails: string[];
  /** Phone numbers that always get the app's texts, in E.164. */
  test_phones: string[];
}

export const SENDING_BRANDS = ["washing", "lights"] as const satisfies readonly Brand[];
export const SENDING_TEST_EMAILS_MAX = 10;
export const SENDING_TEST_PHONES_MAX = 10;

/** What the test site says when someone tries to switch a brand live there. */
export const SENDING_LOCKED_REASON = "This is the test site: it can never send to customers.";

const BRAND_WORDS: Record<Brand, string> = { washing: "Washing", lights: "Christmas lights" };

/** "Washing", "Christmas lights": a brand as the Sending settings name it. */
export const sendingBrandName = (brand: Brand) => BRAND_WORDS[brand];

const asMode = (value: unknown): SendingMode => (value === "live" ? "live" : "test");
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** A plain email address, trimmed and lowercase; "" when it isn't one. */
export function normalizeEmail(value: string | null | undefined): string {
  const s = (value ?? "").trim().toLowerCase();
  return /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(s) ? s : "";
}

/**
 * The settings as kept, with anything missing or unknown filled in safely: a brand is only live when
 * it says exactly "live". `locked` (the server's SENDING_LOCK) keeps both brands in test, whatever is saved.
 */
export function sendingSettings(raw: unknown, options: { locked?: boolean } = {}): SendingSettings {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const emails: string[] = [];
  for (const e of strings(r.test_emails)) {
    const n = normalizeEmail(e);
    if (n && !emails.includes(n)) emails.push(n);
  }
  const phones: string[] = [];
  for (const p of strings(r.test_phones)) {
    const n = phoneE164(p);
    if (n && !phones.includes(n)) phones.push(n);
  }
  return {
    washing: options.locked ? "test" : asMode(r.washing),
    lights: options.locked ? "test" : asMode(r.lights),
    test_emails: emails.slice(0, SENDING_TEST_EMAILS_MAX),
    test_phones: phones.slice(0, SENDING_TEST_PHONES_MAX),
  };
}

/**
 * Whether the server's SENDING_LOCK keeps this site in test mode for good. Not set (or "off" / "live")
 * is unlocked; any other value locks, so a typo ("tset", "true", "1") errs on the safe side rather
 * than leaving the test site able to go live.
 */
export function sendingLocked(value: string | null | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v !== "" && v !== "off" && v !== "live";
}

const split = (input: string | readonly string[]) => (typeof input === "string" ? input.split(/[\n,;]+/) : [...input]).map((s) => s.trim()).filter(Boolean);

/**
 * Test email addresses as typed (one per line, or separated by commas), lowercase, without repeats.
 * Throws with what to fix when one isn't an email address or there are too many.
 */
export function parseTestEmails(input: string | readonly string[]): string[] {
  const out: string[] = [];
  for (const part of split(input)) {
    const email = normalizeEmail(part);
    if (!email) throw new Error(`"${part}" isn't an email address.`);
    if (!out.includes(email)) out.push(email);
  }
  if (out.length > SENDING_TEST_EMAILS_MAX) throw new Error(`Up to ${SENDING_TEST_EMAILS_MAX} test email addresses.`);
  return out;
}

/**
 * Test phone numbers as typed, in E.164, without repeats. Throws with what to fix when one isn't a
 * phone number or there are too many.
 */
export function parseTestPhones(input: string | readonly string[]): string[] {
  const out: string[] = [];
  for (const part of split(input)) {
    const e164 = phoneE164(part);
    if (!e164) throw new Error(`"${part}" isn't a phone number. Type it with its area code, like (470) 555-0101.`);
    if (!out.includes(e164)) out.push(e164);
  }
  if (out.length > SENDING_TEST_PHONES_MAX) throw new Error(`Up to ${SENDING_TEST_PHONES_MAX} test phone numbers.`);
  return out;
}

/** Whether messages about this brand go to everyone. With no brand, both have to be live. */
export function brandLive(settings: Pick<SendingSettings, "washing" | "lights">, brand: Brand | null | undefined): boolean {
  if (brand === "washing" || brand === "lights") return settings[brand] === "live";
  return settings.washing === "live" && settings.lights === "live";
}

/**
 * The brand the safety lock checks for a message sent from a line someone picked (Messages, a field
 * text): the client's own brand when the pick agrees with it, else no brand (both must be live). So
 * picking the wash line can't text a Christmas lights client while lights is in test mode, nor a
 * client whose brand nobody knows. With no pick, the client's brand.
 */
export function lockBrand(picked: Brand | null | undefined, known: Brand | null | undefined): Brand | null {
  if (!picked) return known ?? null;
  return picked === known ? picked : null;
}

/**
 * lockBrand as the extra field a send takes (lib/notify.ts `lockBrand`): given only when it isn't the
 * brand the message is sent as, i.e. when the line picked isn't the client's own.
 */
export function checkedAs(picked: Brand | null | undefined, known: Brand | null | undefined): { lockBrand?: Brand | null } {
  const checked = lockBrand(picked, known);
  return checked === (picked ?? known ?? null) ? {} : { lockBrand: checked };
}

/** Whether every brand is live: nothing is held. */
export const allLive = (settings: Pick<SendingSettings, "washing" | "lights">) => brandLive(settings, null);

/** The team's addresses and numbers: always allowed. */
export interface SendingTeam {
  emails: readonly string[];
  phones: readonly string[];
}

export interface SendingMessage {
  channel: "email" | "sms";
  /** The address or number it's going to. */
  to: string | null | undefined;
  brand?: Brand | null;
}

export type SendingDecision =
  | { allowed: true; why: "live" | "test_list" | "team" }
  | { allowed: false; reason: string };

const sameEmail = (list: readonly string[], to: string) => {
  const n = normalizeEmail(to);
  return Boolean(n) && list.some((e) => normalizeEmail(e) === n);
};
const samePhone = (list: readonly string[], to: string) => {
  const key = phoneMatchKey(to);
  return Boolean(key) && list.some((p) => phoneMatchKey(p) === key);
};

/** Whether this address or number is on the list for its channel. */
export function onList(list: { emails: readonly string[]; phones: readonly string[] }, channel: "email" | "sms", to: string | null | undefined): boolean {
  if (!to) return false;
  return channel === "email" ? sameEmail(list.emails, to) : samePhone(list.phones, to);
}

/**
 * What the app says about a message it held: which brand is in test mode and who still gets them.
 * Starts with "Held:" so whoever reads it (a timeline, an automation's result) sees it wasn't a failure.
 */
export function heldReason(channel: "email" | "sms", brand: Brand | null | undefined): string {
  const what = channel === "email" ? "emails" : "texts";
  const who = brand === "washing" || brand === "lights" ? `${sendingBrandName(brand)} is in test mode` : "Sending is in test mode (a message about no one brand goes only once both are live)";
  return `Held: ${who}, so ${what} only go to the test list and the team. Switch it live in Settings → Sending.`;
}

/** Whether a reason is one of heldReason's. */
export const isHeldReason = (reason: string | null | undefined) => /^Held: /.test(reason ?? "");

/**
 * May the app send this? Yes when its brand is live (both, for no brand), or the recipient is on the
 * test list, or on the team (when `team` is given; without it, the team isn't checked yet).
 */
export function sendingDecision(settings: SendingSettings, message: SendingMessage, team?: SendingTeam | null): SendingDecision {
  if (brandLive(settings, message.brand ?? null)) return { allowed: true, why: "live" };
  if (onList({ emails: settings.test_emails, phones: settings.test_phones }, message.channel, message.to)) return { allowed: true, why: "test_list" };
  if (team && onList(team, message.channel, message.to)) return { allowed: true, why: "team" };
  return { allowed: false, reason: heldReason(message.channel, message.brand ?? null) };
}

/** The brands still in test mode, for the banner and the Quo panel. */
export const testBrands = (settings: Pick<SendingSettings, "washing" | "lights">): Brand[] => SENDING_BRANDS.filter((b) => settings[b] !== "live");

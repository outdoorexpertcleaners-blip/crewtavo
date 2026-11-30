/**
 * Email and SMS. Email goes out through, in order:
 *   0. for an email to a client about something of the second brand (Christmas lights: `brand`,
 *      services/brand.ts brandFor), that brand's own mailbox when one is connected (Settings → Email,
 *      LIGHTS_MAILBOX), from the brand's name, with replies to that mailbox;
 *   1. the company's own connected mailbox (Settings → Email): Gmail, Zoho, Microsoft 365... over
 *      SMTP with an app password, or the company's Resend key;
 *   2. the server's Resend account (RESEND_API_KEY, EMAIL_FROM), if whoever installed it set one;
 *   3. in development, the local Mailpit inbox (MAILPIT_URL).
 * SMS goes through the company's Quo when it set one up (Apps → Quo, lib/quo.ts: its own lines, one
 * per brand, and while it's test only, only to its test numbers), else Twilio over REST: the
 * company's own account when it connected one (Apps → Twilio), else the server's (lib/twilio.ts). When nothing is set up, sends are skipped and the caller gets
 * { sent: false } plus the reason; the UI can then offer the link to copy instead.
 * How each send for a company went is noted (noteSending), so its owners and admins hear on the bell
 * and by push when its email or texts stop going out, and not only on Settings → Email.
 *
 * Before any of that, a company's email or text passes the safety lock (Settings → Sending,
 * lib/sending.ts): while its brand is in test mode it goes only to the test list and the team, and
 * anything else is held: not sent, { sent: false, held: true } with the reason, and not counted as
 * sending failing. Email and texts with no company (the server's own: sign-in links for an account
 * that isn't one business's) aren't held.
 */
import { isPersonalMailDomain, isPlaceholderEmail } from "@crewtavo/core/email";
import { brandName, spokenName } from "@crewtavo/core/proposal";
import type { Env } from "../env";
import { decryptJson } from "./crypto";
import { reportError } from "./monitoring";
import { smtpSend, SmtpError, type SmtpSettings } from "./smtp";
import { adminClient } from "./supabase";
import { quoBrandOf, quoLineFor } from "@crewtavo/core/quo";
import { isHeldReason, sendingBrandName } from "@crewtavo/core/sending";
import { companyQuo, postQuoMessage, type QuoAccount } from "./quo";
import { logHeld, sendingAllowed } from "./sending";
import { companyTwilio, postMessage, twilioFor, type TwilioAccount } from "./twilio";

export interface SendResult {
  sent: boolean;
  /** The Quo line it went out on (washing or lights), when it went through Quo. */
  line?: "washing" | "lights";
  id?: string;
  reason?: string;
  /** The provider's HTTP status when it turned the email or text down: 401/403 is the key, 429 a limit. */
  status?: number;
  /** Twilio's error code when it refused a text: 21610 is a number that texted STOP. */
  code?: number;
  /**
   * Held by the safety lock (Settings → Sending): its brand is in test mode and the recipient isn't on
   * the test list or the team. Nothing is wrong with sending, and trying again won't send it.
   */
  held?: true;
}

/**
 * The safety lock, asked before every email and text a company sends (lib/sending.ts): null when it
 * may go, else what the caller gets back instead of sending. Never throws: when the settings can't be
 * read, it holds.
 */
async function held(env: Env, companyId: string, message: { channel: "email" | "sms"; to: string; brand?: "washing" | "lights" | null }): Promise<SendResult | null> {
  const decision = await sendingAllowed(env, companyId, message);
  if (decision.allowed) return null;
  logHeld(companyId, message);
  return { sent: false, held: true, reason: decision.reason };
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  /** Display name for the sender, usually the company name. */
  fromName?: string;
  /**
   * The brand a client's email is about (services/brand.ts brandFor). "lights" goes from the
   * lights mailbox when one is connected; anything else, or none, from the main sender.
   */
  brand?: "washing" | "lights" | null;
  /**
   * The brand the safety lock checks, when it isn't `brand`: a line or mailbox someone picked that
   * may not be the client's own (core sending.ts lockBrand). Null checks it as about no brand (both
   * live). Left out, the lock checks `brand`.
   */
  lockBrand?: "washing" | "lights" | null;
}

/**
 * Where each mailbox is kept (integrations and integration_secrets, by provider): the business's
 * main one, and the second brand's (Christmas lights), which only its clients' emails use.
 */
export const MAIN_MAILBOX = "email";
export const LIGHTS_MAILBOX = "email_lights";
export type MailboxSlot = typeof MAIN_MAILBOX | typeof LIGHTS_MAILBOX;

/** Non-secret mailbox settings, stored in integrations.settings (provider "email"). */
export interface MailboxSettings {
  preset: string;
  kind: "smtp" | "resend";
  host?: string;
  port?: number;
  security?: "tls" | "starttls";
  username?: string;
  from_email: string;
  from_name?: string | null;
}
/** Secret part, AES-encrypted in integration_secrets. */
export interface MailboxSecret {
  password?: string;
  api_key?: string;
}

type Mailbox = {
  provider: MailboxSlot;
  settings: MailboxSettings;
  secret: MailboxSecret;
  status: string;
  /** The lights mailbox's sender name when none was typed: the brand's name (proposal settings), said without "LLC". */
  brandName?: string;
};

const cache = new Map<string, { at: number; value: Mailbox | null }>();
const CACHE_MS = 60_000;
/** A provider that doesn't answer in time counts as unreachable, so the send is recorded as failed. */
const TIMEOUT_MS = 15_000;

/**
 * The company's connected mailbox, if any: its main one, or with LIGHTS_MAILBOX the lights brand's
 * (cached for a minute; campaigns send many at once).
 */
export async function loadMailbox(env: Env, companyId: string, provider: MailboxSlot = MAIN_MAILBOX): Promise<Mailbox | null> {
  const key = `${companyId}:${provider}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const admin = adminClient(env);
  const [row, secret, company] = await Promise.all([
    admin.from("integrations").select("status, settings").eq("company_id", companyId).eq("provider", provider).maybeSingle(),
    admin.from("integration_secrets").select("ciphertext").eq("company_id", companyId).eq("provider", provider).maybeSingle(),
    provider === LIGHTS_MAILBOX ? admin.from("companies").select("name, settings").eq("id", companyId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  let value: Mailbox | null = null;
  if (row.data && row.data.status !== "disconnected" && secret.data) {
    try {
      value = { provider, settings: row.data.settings as unknown as MailboxSettings, secret: await decryptJson<MailboxSecret>(env, secret.data.ciphertext), status: row.data.status };
      if (company.data) value.brandName = spokenName(brandName(company.data.settings, "lights", company.data.name));
    } catch (error) {
      reportError(error, { feature: "mailbox" });
    }
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Whether any company has a mailbox (anyMailbox), cached alongside. */
let someMailbox: { at: number; value: boolean } | null = null;

export const forgetMailbox = (companyId: string) => {
  cache.delete(`${companyId}:${MAIN_MAILBOX}`);
  cache.delete(`${companyId}:${LIGHTS_MAILBOX}`);
  someMailbox = null;
  // The next email says afresh how sending is going.
  working.delete(`${companyId}:email`);
};

/**
 * Whether any company here sends email from its own mailbox (cached for a minute), for what the
 * sign-in page offers before anyone is known (GET /api/config). Null when it can't be told.
 */
export async function anyMailbox(env: Env): Promise<boolean | null> {
  if (someMailbox && Date.now() - someMailbox.at < CACHE_MS) return someMailbox.value;
  const { data, error } = await adminClient(env).from("integrations").select("company_id").eq("provider", MAIN_MAILBOX).neq("status", "disconnected").limit(1);
  if (error) {
    reportError(new Error(`Couldn't tell whether any company has a mailbox: ${error.message}`), { feature: "mailbox" });
    return null;
  }
  someMailbox = { at: Date.now(), value: Boolean(data?.length) };
  return someMailbox.value;
}

/** Is there a server-wide way to send (Resend for the whole install, or Mailpit in development)? */
export const emailConfigured = (env: Env) => Boolean((env.RESEND_API_KEY && env.EMAIL_FROM) || env.MAILPIT_URL);
/** The same for texts: the server's own Twilio account (or Mailpit in development). A company may have its own: smsReady. */
export const smsConfigured = (env: Env) => Boolean((env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER) || env.MAILPIT_URL);

/** Can this company send email (its own mailbox, or the server's)? */
export async function emailReady(env: Env, companyId?: string | null): Promise<boolean> {
  if (companyId && (await loadMailbox(env, companyId).catch(() => null))) return true;
  return emailConfigured(env);
}

/** Can this company send texts (its own Twilio account, or the server's)? */
export async function smsReady(env: Env, companyId?: string | null): Promise<boolean> {
  if (companyId && (await companyQuo(env, companyId).catch(() => null))) return true;
  if (companyId && (await companyTwilio(env, companyId).catch(() => null))) return true;
  return smsConfigured(env);
}

/** `"Name" <email>`: quoted, so a comma in the name ("Acme Lawn Care, LLC") doesn't split it in two. */
export function fromAddress(name: string | null | undefined, email: string): string {
  const clean = (name ?? "").replace(/[\r\n<>]+/g, " ").trim();
  return clean ? `"${clean.replace(/[\\"]/g, "\\$&")}" <${email}>` : email;
}

const smtpOf = (settings: MailboxSettings, secret: MailboxSecret): SmtpSettings => ({
  host: settings.host!, port: settings.port!, security: settings.security ?? "tls", username: settings.username!, password: secret.password ?? "",
});

/** Send through a mailbox's settings (also used by Settings → Email to test before saving). */
export async function sendWithMailbox(settings: MailboxSettings, secret: MailboxSecret, message: EmailMessage): Promise<SendResult> {
  const fromName = settings.from_name || message.fromName || null;
  if (settings.kind === "resend") {
    return resendSend(secret.api_key ?? "", fromAddress(fromName, settings.from_email), message);
  }
  const smtp = smtpOf(settings, secret);
  try {
    const { id } = await smtpSend(smtp, { from: { name: fromName, email: settings.from_email }, to: message.to, subject: message.subject, text: message.text, html: message.html, replyTo: message.replyTo, headers: message.headers });
    return { sent: true, id };
  } catch (error) {
    if (error instanceof SmtpError) return { sent: false, reason: error.message };
    throw error;
  }
}

/**
 * Does the company's mailbox still sign in? Checked without sending, as Settings → Email does before
 * saving. A Resend key can't be checked without sending, so it passes. A refused sign-in shows in Settings.
 */
export async function checkMailbox(env: Env, companyId: string, mailbox: Mailbox): Promise<boolean> {
  if (mailbox.settings.kind !== "smtp") return true;
  let result: SendResult = { sent: true };
  try {
    await smtpSend(smtpOf(mailbox.settings, mailbox.secret), null);
  } catch (error) {
    if (!(error instanceof SmtpError)) throw error;
    result = { sent: false, reason: error.message };
  }
  await noteMailboxHealth(env, companyId, mailbox, result);
  // A sign-in that still works doesn't mean emails are going out again, so only a refusal is passed on.
  if (!result.sent) await noteSending(env, companyId, "email", result);
  return result.sent;
}

/**
 * Send an email for a company (or, without one, from the server's own sender). `only` (Settings →
 * Email's test of the lights mailbox) sends a lights email through the lights mailbox or not at all.
 */
export async function sendEmail(env: Env, message: EmailMessage, companyId?: string | null, options: { only?: boolean } = {}): Promise<SendResult> {
  // A sub's stand-in address (a sign-in without an email of their own) never gets anything.
  if (isPlaceholderEmail(message.to)) return { sent: false, reason: "They have no email address. Text them instead." };
  // The safety lock comes first, so a held email never reaches any mailbox or service.
  if (companyId) {
    const hold = await held(env, companyId, { channel: "email", to: message.to, brand: message.lockBrand !== undefined ? message.lockBrand : (message.brand ?? null) });
    if (hold) return hold;
  }
  if (companyId && message.brand === "lights") {
    const lights = await loadMailbox(env, companyId, LIGHTS_MAILBOX).catch(() => null);
    if (!lights && options.only) return { sent: false, reason: "The Christmas lights mailbox isn't connected." };
    if (lights) {
      const result = await sendFromLights(lights, message);
      await noteMailboxHealth(env, companyId, lights, result);
      // A refused sign-in sent nothing: it shows on Settings → Email, and the main sender takes the
      // email, so the client still gets it. Anything else (the server didn't answer) may have gone,
      // so it isn't sent a second way.
      if (result.sent || options.only || sendProblem(result) !== "sign_in") {
        // The bell's "emails aren't going out" is about the main sender (invites, codes, washing):
        // a lights email that went mustn't clear it, and a refused lights sign-in shows on the
        // lights section of Settings → Email instead. Other lights failures still count.
        if (!result.sent && sendProblem(result) !== "sign_in") await noteSending(env, companyId, "email", result);
        return result;
      }
    }
  }
  if (companyId) {
    const mailbox = await loadMailbox(env, companyId).catch(() => null);
    if (mailbox) {
      const result = await sendWithMailbox(mailbox.settings, mailbox.secret, message);
      await noteMailboxHealth(env, companyId, mailbox, result);
      await noteSending(env, companyId, "email", result);
      return result;
    }
  }
  if ((!env.RESEND_API_KEY || !env.EMAIL_FROM) && env.MAILPIT_URL) return mailpit(env, { ...message, from: env.EMAIL_FROM });
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return { sent: false, reason: "Email isn't set up yet. An admin can connect the company's email in Settings → Email." };
  const result = await resendSend(env.RESEND_API_KEY, env.EMAIL_FROM, message);
  if (companyId) await noteSending(env, companyId, "email", result);
  return result;
}

/**
 * An email through the lights mailbox: from the name typed for it, else the brand's own name, and
 * replies to that mailbox, not the business's main address.
 */
export function sendFromLights(lights: Pick<Mailbox, "settings" | "secret" | "brandName">, message: EmailMessage): Promise<SendResult> {
  return sendWithMailbox(lights.settings, lights.secret, { ...message, fromName: lights.brandName || message.fromName, replyTo: lights.settings.from_email });
}

/** A send that worked is reported to the database again after this long; in between, it's taken as still working. */
const WORKING_MS = 10 * 60_000;
/** When each company's email and texts were last reported working, by company and channel. */
const working = new Map<string, number>();

const SENDING_WARNING = {
  email: {
    title: "Emails aren't going out",
    lead: "The last few emails didn't go.",
    fix: "Quotes, invoices and reminders won't reach anyone by email until it's fixed, in Settings → Email.",
  },
  sms: {
    title: "Texts aren't going out",
    lead: "The last few texts didn't go.",
    fix: "Reminders and other texts won't reach anyone until it's fixed. Check the Twilio account, and the Twilio keys this app was set up with.",
  },
};
/** The same for a company on its own Twilio account, which it fixes itself on the Apps page. */
const OWN_TWILIO_FIX = "Reminders and other texts won't reach anyone until it's fixed. Check your Twilio account, then connect it again in Apps → Twilio.";

/**
 * Tells the database how a company's email or text went, so its owners and admins hear when sending
 * stops (public.note_sending): at once when the sign-in is refused, and after a few failures in a
 * row otherwise, once, on the bell and by push. A send that works clears it. An address or number
 * that can't be sent to says nothing about the company's sending, so it isn't counted. Never throws:
 * whether the message went is already known, and this mustn't change it.
 */
export async function noteSending(env: Env, companyId: string, channel: "email" | "sms", result: SendResult, ownTwilio = false): Promise<void> {
  const problem = result.sent ? null : sendProblem(result);
  // A message held in test mode says nothing about whether sending works.
  if (problem === "unset" || problem === "recipient" || problem === "held") return;
  const key = `${companyId}:${channel}`;
  if (!problem && Date.now() - (working.get(key) ?? 0) < WORKING_MS) return;
  // After a failure, the next send that works is always reported, to clear it.
  if (problem) working.delete(key);
  try {
    const words = SENDING_WARNING[channel];
    const reason = (result.reason ?? "").trim().slice(0, 500);
    const { error } = await adminClient(env).rpc(
      "note_sending",
      problem
        ? {
            p_company: companyId, p_channel: channel, p_ok: false, p_error: reason, p_refused: problem === "sign_in",
            p_title: words.title, p_body: [problem === "sign_in" ? "" : words.lead, reason, channel === "sms" && ownTwilio ? OWN_TWILIO_FIX : words.fix].filter(Boolean).join(" "),
          }
        : { p_company: companyId, p_channel: channel, p_ok: true },
    );
    if (error) throw new Error(error.message);
    if (!problem) working.set(key, Date.now());
  } catch (error) {
    reportError(error, { feature: "sending-health" });
  }
}

/** The company's email or texts were just seen to work (its mailbox connected again): clear any warning now. */
export async function sendingWorks(env: Env, companyId: string, channel: "email" | "sms"): Promise<void> {
  working.delete(`${companyId}:${channel}`);
  await noteSending(env, companyId, channel, { sent: true });
}

/** Twilio's codes for a number that can't be texted: not a number, not a mobile, unreachable, or it texted STOP. */
const TWILIO_BAD_NUMBER = [21211, 21214, 21217, 21610, 21612, 21614];

/**
 * Why an email or text didn't go, for whoever decides whether to try again: "held" (the safety lock
 * kept it back: its brand is in test mode, so another try won't send it either), "unset" (nothing is
 * set up to send with), "recipient" (that one address or number can't be sent to, so another try
 * won't help and nothing is wrong with the company's sending), "sign_in" (the mailbox, key or account
 * was refused) or "provider" (anything else: unreachable, a limit, an outage).
 */
export function sendProblem(result: SendResult): "held" | "unset" | "recipient" | "sign_in" | "provider" {
  const reason = result.reason ?? "";
  if (result.held || isHeldReason(reason)) return "held";
  if (/isn't set up/i.test(reason)) return "unset";
  if (TWILIO_BAD_NUMBER.includes(result.code ?? 0) || /wouldn't send to that address|isn't a valid email address|email address isn't valid|have no email address/i.test(reason)) return "recipient";
  if (result.status === 401 || result.status === 403 || /password|sign-in|didn't accept|turned off/i.test(reason)) return "sign_in";
  return "provider";
}

/**
 * Show a broken mailbox (changed password, revoked app password, a Resend key that's revoked or not
 * allowed to send) in Settings, and clear it once it works again.
 */
async function noteMailboxHealth(env: Env, companyId: string, mailbox: Mailbox, result: SendResult) {
  const failedSignIn = !result.sent && sendProblem(result) === "sign_in";
  const next = result.sent ? "connected" : failedSignIn ? "error" : mailbox.status;
  if (next === mailbox.status) return;
  mailbox.status = next;
  await adminClient(env)
    .from("integrations")
    .update({ status: next, last_error: result.sent ? null : (result.reason ?? "").slice(0, 500) })
    .eq("company_id", companyId)
    .eq("provider", mailbox.provider);
}

async function resendSend(apiKey: string, from: string, message: EmailMessage): Promise<SendResult> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
      reply_to: message.replyTo,
      headers: message.headers,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!response) return { sent: false, reason: "Couldn't reach Resend. Try again." };
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { message?: string };
    return { sent: false, status: response.status, reason: resendProblem(response.status, detail.message ?? "") };
  }
  const body = (await response.json().catch(() => ({}))) as { id?: string };
  return { sent: true, id: body.id };
}

/**
 * Resend's refusals in words the person setting up email can act on. These show in Settings → Email
 * and wherever a send fails; anything not listed keeps Resend's own message.
 */
export function resendProblem(status: number, message: string): string {
  const keyDomain = message.match(/not authorized to send emails from ([a-z0-9.-]+[a-z0-9])/i)?.[1];
  if (keyDomain) {
    return `This Resend API key can only send from a different domain, not ${keyDomain}. In Resend, create a new API key with Sending access for all domains (or for ${keyDomain}) and use it instead, or send from an address on the domain the key is for.`;
  }
  const unverified = message.match(/the\s+`?([a-z0-9.-]+[a-z0-9])`?\s+domain is not verified/i)?.[1];
  if (unverified && isPersonalMailDomain(unverified)) {
    return `Resend can't send from a ${unverified} address. Send from an address on your own domain (the one you added in Resend), like office@yourcompany.com.`;
  }
  if (unverified) {
    return `${unverified} isn't verified in Resend yet. In Resend, open Domains, check every DNS record for it is added, and wait until it shows Verified (usually within 15 minutes). Or send from an address on a domain that's already verified.`;
  }
  if (/only send testing emails to your own email/i.test(message)) {
    return "This Resend account has no verified domain yet, so it only sends tests to its owner. Add your domain under Domains in Resend, wait until it shows Verified, and send from an address on it.";
  }
  if (/suspended/i.test(message)) return "Resend has suspended this API key. Check the Resend account, or ask Resend's support why.";
  if (status === 401 || /api key is (invalid|not active)|missing api key/i.test(message)) {
    return "Resend didn't accept this API key. It may have been deleted, or only part of it was copied. Create a new one under API keys in Resend and paste the whole key (it starts with re_).";
  }
  if (/daily .*quota/i.test(message)) {
    return "This Resend account has reached its daily sending limit (100 emails on the free plan). Sending starts again after midnight UTC, or upgrade the Resend plan to send more.";
  }
  if (/monthly .*quota/i.test(message)) {
    return "This Resend account has reached its monthly sending limit (3,000 emails on the free plan). Upgrade the Resend plan to keep sending this month.";
  }
  // A bounced address, not Resend's: said so, not in Resend's own words (an ask to a client's typo).
  if (status === 422 && /`to`|\bto\b field/i.test(message)) return "That email address isn't valid, so Resend didn't send it.";
  if (status === 429) return "Resend got too many emails at once. Try again in a minute.";
  if (status >= 500) return "Resend is having trouble right now. Try again in a few minutes.";
  return `Resend refused it (${status}${message ? `: ${message}` : ""}).`;
}

/** Development transport: Mailpit's HTTP send API. */
async function mailpit(env: Env, message: EmailMessage & { from?: string }): Promise<SendResult> {
  const fromMatch = (message.from || `${message.fromName ?? "Outdoor Expert"} <noreply@crewtavo.local>`).match(/^(.*)<(.+)>$/);
  const response = await fetch(`${env.MAILPIT_URL!.replace(/\/$/, "")}/api/v1/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      From: fromMatch ? { Name: fromMatch[1].trim(), Email: fromMatch[2].trim() } : { Email: message.from || "noreply@crewtavo.local" },
      To: [{ Email: message.to }],
      Subject: message.subject,
      Text: message.text,
      HTML: message.html,
      ReplyTo: message.replyTo ? [{ Email: message.replyTo }] : undefined,
      Headers: message.headers,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!response?.ok) return { sent: false, reason: "Couldn't reach the local Mailpit inbox." };
  const body = (await response.json().catch(() => ({}))) as { ID?: string };
  return { sent: true, id: body.ID };
}

/**
 * Send a text, from the company's own Twilio account when it has one, else the server's. `company`
 * says whose account when someone is sending by hand and watching how it goes. Given as
 * `companyId` (sends nobody is watching: notifications, automations, review asks), how it went is
 * also noted, so its owners hear when texts stop going out (noteSending).
 */
export async function sendSms(env: Env, message: { to: string; body: string; company?: string | null; brand?: "washing" | "lights" | null; lockBrand?: "washing" | "lights" | null }, companyId?: string | null): Promise<SendResult> {
  const whose = companyId ?? message.company ?? null;
  // The safety lock comes first, so a held text never reaches Quo, Twilio or Mailpit.
  if (whose) {
    // lockBrand (see EmailMessage) when the line was picked by hand.
    const hold = await held(env, whose, { channel: "sms", to: message.to, brand: message.lockBrand !== undefined ? message.lockBrand : (message.brand ?? null) });
    if (hold) return hold;
  }
  const quo = whose ? await companyQuo(env, whose).catch(() => null) : null;
  if (quo) {
    const result = await quoOut(quo, message);
    if (companyId) await noteSending(env, companyId, "sms", result, true);
    return result;
  }
  const account = await twilioFor(env, whose);
  const result = await textOut(env, account, message);
  if (account?.own && whose) await noteTwilioHealth(env, whose, account, result);
  if (companyId) await noteSending(env, companyId, "sms", result, Boolean(account?.own));
  return result;
}

/**
 * Show a company's own Twilio account that stopped signing in (a changed Auth Token, a closed
 * account) on its Apps page, and clear it once a text goes through again.
 */
async function noteTwilioHealth(env: Env, companyId: string, account: TwilioAccount, result: SendResult) {
  const refused = !result.sent && sendProblem(result) === "sign_in";
  const next = result.sent ? "connected" : refused ? "error" : account.status;
  if (!next || next === account.status) return;
  account.status = next;
  await adminClient(env)
    .from("integrations")
    .update({ status: next, last_error: result.sent ? null : (result.reason ?? "").slice(0, 500) })
    .eq("company_id", companyId)
    .eq("provider", "twilio");
}

/**
 * A text through the company's Quo: from the line for its brand, never the other brand's (sendSms has
 * already checked the safety lock). In practice mode nothing leaves the app.
 */
async function quoOut(quo: QuoAccount, message: { to: string; body: string; brand?: "washing" | "lights" | null }): Promise<SendResult> {
  const line = quoLineFor(quo.settings, message.brand ?? null);
  if (quo.settings.practice) return { sent: true, id: `practice-${crypto.randomUUID()}`, ...(line ? { line: quoBrandOf(quo.settings, line.id) ?? "washing" } : {}) };
  // A text about one brand with no line of its own: not sent from the other brand's line. Said as
  // "isn't set up", so it isn't taken for texting being broken.
  if (!line && message.brand) {
    const other = message.brand === "lights" ? "wash" : "lighting";
    return { sent: false, reason: `Not sent: the ${sendingBrandName(message.brand).toLowerCase()} line isn't set up in Apps → Quo, and these texts never go from the ${other} line.` };
  }
  if (!line || !quo.apiKey) return { sent: false, reason: "Quo has no line to text from. Pick one on Apps → Quo." };
  const brand = quoBrandOf(quo.settings, line.id) ?? undefined;
  return { ...(await postQuoMessage(quo.apiKey, line, message)), ...(brand ? { line: brand } : {}) };
}

async function textOut(env: Env, account: TwilioAccount | null, message: { to: string; body: string }): Promise<SendResult> {
  if (!account && env.MAILPIT_URL) {
    const digits = message.to.replace(/[^0-9]/g, "") || "unknown";
    return mailpit(env, { to: `sms-${digits}@sms.local`, subject: `Text to ${message.to}`, text: message.body });
  }
  if (!account) return { sent: false, reason: "Texting isn't set up yet. An admin can connect a Twilio account in Apps → Twilio." };
  const response = await postMessage(account, message);
  if (!response) return { sent: false, reason: "Couldn't reach the text provider. Try again." };
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { message?: string; code?: number };
    return {
      sent: false,
      status: response.status,
      reason: `The text provider refused it (${response.status}${detail.message ? `: ${detail.message}` : ""}).`,
      ...(typeof detail.code === "number" ? { code: detail.code } : {}),
    };
  }
  const body = (await response.json().catch(() => ({}))) as { sid?: string };
  return { sent: true, id: body.sid };
}

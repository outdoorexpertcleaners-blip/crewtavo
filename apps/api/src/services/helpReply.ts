/**
 * The answer to a HELP text. The business's forms promise "Reply STOP to stop, HELP for help" (core
 * marketing.ts textDisclosure), and the carriers' A2P rules (CTIA's messaging handbook) expect a
 * HELP text to be answered with who's texting, how to reach them and how to opt out. Quo answers
 * STOP and START by itself but not HELP, so a HELP that comes in through Quo (routes/quo.ts
 * receiveQuoText) is answered here, once, from the line it came to:
 *
 *   "Outdoor Expert Cleaners: for help call or text (470) 567-5465 or email ... Msg & data rates
 *    may apply. Reply STOP to opt out."
 *
 * The brand's name, phone and email are its Big Proposal letterhead's (Settings → Proposal), else
 * the company's own (core helpReplyText). Twilio answers HELP itself (its default reply, or the
 * one set in Advanced Opt-Out), so a HELP that comes in through Twilio isn't answered again here.
 *
 * Never more than one answer a day to a number on a line (rate_limit_hit, lib/limit.ts allowStrict:
 * when it can't be counted, none is sent), so two auto-responders can't text each other in a loop.
 * Never to a number that texted STOP (sms_stops), and never past Settings → Sending's test mode
 * (lib/notify.ts sendSms holds it). The HELP text itself is filed as any text is
 * (services/inboundTexts.ts); the answer goes on the timeline of each client it was filed under.
 */
import { helpReplyText, isHelpText } from "@crewtavo/core/marketing";
import { brandName, proposalSettings, spokenName } from "@crewtavo/core/proposal";
import { phoneMatchKey } from "@crewtavo/core/recipients";
import type { Env } from "../env";
import { allowStrict } from "../lib/limit";
import { sendSms, type SendResult } from "../lib/notify";
import type { Db } from "../lib/supabase";
import { noteTold } from "./stopLine";
import { numberStopped, phoneKey } from "./textsOff";

/** A day: at most one answer to a number on a line in it. */
export const HELP_REPLY_WINDOW_S = 86_400;
/** A contact's number kept under several clients: the answer goes on this many of their timelines at most. */
const CONTACT_CLIENTS = 5;

export type HelpOutcome = "not_help" | "no_line" | "stopped" | "limited" | "no_company" | "sent" | "not_sent";

export interface HelpDeps {
  send: (env: Env, message: { to: string; body: string; brand: "washing" | "lights" }, companyId: string) => Promise<SendResult>;
  allow: (env: Env, key: string, max: number, windowSeconds: number) => Promise<boolean>;
}

const realDeps: HelpDeps = { send: (env, message, companyId) => sendSms(env, message, companyId), allow: allowStrict };

/** The answer as the brand's line sends it: the brand's name, phone and email, else the company's. */
export function helpReplyFor(company: { name: string; phone?: string | null; email?: string | null; settings: unknown }, line: "washing" | "lights"): string {
  const own = proposalSettings(company.settings).brands[line];
  return helpReplyText({
    name: spokenName(brandName(company.settings, line, company.name)),
    phone: own.phone.trim() || company.phone || null,
    email: own.email.trim() || company.email || null,
  });
}

/**
 * Answers a text that came in on a brand's Quo line when it's HELP (or INFO). What happened. Never
 * throws for a send that didn't go; a database problem reading the company or the stops does.
 */
export async function answerHelp(
  env: Env, admin: Db, companyId: string, text: { from: string; body: string; line: "washing" | "lights" | null | undefined }, deps: HelpDeps = realDeps,
): Promise<HelpOutcome> {
  if (!isHelpText(text.body)) return "not_help";
  // A line that's neither brand's: there's no answering from the line it came to.
  if (!text.line) return "no_line";
  const key = phoneMatchKey(text.from);
  if (!key) return "no_line";
  if (await numberStopped(admin, companyId, text.from)) return "stopped";
  if (!(await deps.allow(env, `help-reply:${companyId}:${text.line}:${key}`, 1, HELP_REPLY_WINDOW_S))) return "limited";
  const { data: company, error } = await admin.from("companies").select("name, phone, email, settings").eq("id", companyId).maybeSingle();
  if (error) throw new Error(`Couldn't read the company to answer a HELP text: ${error.message}`);
  if (!company) return "no_company";
  const body = helpReplyFor(company, text.line);
  const result = await deps.send(env, { to: text.from, body, brand: text.line }, companyId);
  // A held text (test mode) wasn't sent and isn't kept: nothing went to anyone.
  if (result.held) return "not_sent";
  // Practice mode "sends" without a real text, so the number hasn't really been told how to stop.
  if (result.sent && !result.id?.startsWith("practice-")) await noteTold(admin, companyId, text.from);
  await keepOnTimelines(admin, companyId, text.from, body, result, result.line ?? text.line);
  return result.sent ? "sent" : "not_sent";
}

/** The answer on the timeline of each client the HELP was filed under: the client whose phone it is, else a contact's clients. */
async function keepOnTimelines(admin: Db, companyId: string, from: string, body: string, result: SendResult, line: "washing" | "lights") {
  const want = phoneKey(from);
  const last4 = want.slice(-4);
  const [{ data: clients }, { data: contacts }] = await Promise.all([
    admin.from("clients").select("id, phone, display_name").eq("company_id", companyId).not("phone", "is", null).ilike("phone", `%${last4}%`).limit(50),
    admin.from("client_contacts").select("client_id, name, phone").eq("company_id", companyId).not("phone", "is", null).ilike("phone", `%${last4}%`).limit(50),
  ]);
  const own = (clients ?? []).filter((c) => phoneKey(c.phone) === want);
  const targets = own.length
    ? own.map((c) => ({ client_id: c.id, name: c.display_name }))
    : [...new Map((contacts ?? []).filter((c) => phoneKey(c.phone) === want).map((c) => [c.client_id, { client_id: c.client_id, name: c.name }])).values()].slice(0, CONTACT_CLIENTS);
  for (const target of targets) {
    const { error } = await admin.from("messages").insert({
      company_id: companyId, client_id: target.client_id, channel: "sms", direction: "out", body, status: result.sent ? "sent" : "failed",
      external_id: result.id ?? null, sent_by: null, line,
      recipients: [{ to: from, name: target.name, ...(result.sent ? {} : { failed: true }) }],
    });
    if (error) console.error(`Couldn't keep the answer to a HELP text on the timeline: ${error.message}`);
  }
}

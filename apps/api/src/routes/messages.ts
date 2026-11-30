/**
 * Messaging: send an email or text to a client from the message center, and receive replies to
 * texts (Twilio webhook). Every message is recorded on the client's timeline; a text from a
 * contact's phone goes there too, and one from a number nobody knows is kept for the office to
 * attach to a client (services/inboundTexts.ts). A client who texts STOP has texts off
 * (clients.sms_opt_out_at) until they text START, and no number that texted STOP is texted
 * (sms_stops, services/textsOff.ts). The office turns texts off, and back on, for someone who
 * asked another way (POST /clients/:id/texts).
 *
 * Field crew and crew leads reply to clients from Messages too, by text only (the office's email
 * stays the office's): the client's own phone, never a number typed in, from the line they pick,
 * within the same hourly cap as texts from the field (routes/fieldTexts.ts FIELD_TEXTS_PER_HOUR),
 * with the stop line on a number's first text, and written by the server with who sent it.
 */
import { checkedAs } from "@crewtavo/core/sending";
import { OFFICE, SALES, STAFF } from "@crewtavo/core";
import { asksToStopTexts, smsKeyword, STOP_HOWS } from "@crewtavo/core/marketing";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { addressHistory } from "../lib/address";
import { kickAutomations } from "../lib/background";
import { requireCompany, requireUser } from "../lib/auth";
import { safeEqual } from "../lib/crypto";
import { isEmail, renderEmail } from "../lib/email";
import { appUrl, dbError, HttpError, must, param, readJson, uuid } from "../lib/http";
import { allow } from "../lib/limit";
import { sentToClient } from "../lib/links";
import { sendEmail, sendSms } from "../lib/notify";
import { inboundAccounts } from "../lib/twilio";
import { adminClient } from "../lib/supabase";
import { companyAddress } from "../services/automations";
import { brandFor } from "../services/brand";
import { logoImage } from "../services/logo";
import { receiveText } from "../services/inboundTexts";
import { textWithStopLine } from "../services/stopLine";
import { FIELD_TEXTS_PER_HOUR } from "./fieldTexts";
import { noteRefusedText, numberStopped, numberStoppedRefusal, phoneKey, setTexts, TextsRefusal, textsOffRefusal, textsOffTo } from "../services/textsOff";

export const messages = new Hono<AppEnv>();

/** Whether this level sends only texts from Messages, to the client's own phone (the crew, not the office or sales). */
export const textsOnly = (role: string) => !(SALES as readonly string[]).includes(role);

messages.post("/messages/send", requireUser, requireCompany(STAFF), async (c) => {
  const body = await readJson(
    c,
    z.object({
      client_id: uuid,
      channel: z.enum(["email", "sms"]),
      to: z.string().trim().max(200).optional(),
      subject: z.string().trim().max(200).optional(),
      body: z.string().trim().min(1).max(10_000),
      // A text's Quo line, picked in the reply box (Send from: Wash line or Lighting line).
      line: z.enum(["washing", "lights"]).optional(),
    }),
  );
  const { db, companyId, userId } = c.var;
  // The crew texts; email is the office's and sales'.
  const crew = textsOnly(c.var.role);
  if (crew && body.channel !== "sms") throw new HttpError(403, "You don't have permission to do that. Ask an admin if you need it.");
  // As the person: a client they can't read is not found.
  const client = must(await db.from("clients").select("id, display_name, email, phone, sms_opt_out_at").eq("id", body.client_id).eq("company_id", companyId).maybeSingle(), "Client not found.");
  let result: { sent: boolean; id?: string; reason?: string; line?: "washing" | "lights"; held?: true };
  let to: string;
  if (body.channel === "email") {
    const company = must(await db.from("companies").select("name, email, phone, address, settings").eq("id", companyId).maybeSingle());
    to = body.to || client.email || "";
    if (!isEmail(to)) throw new HttpError(400, `${client.display_name} has no valid email address.`);
    if (!body.subject) throw new HttpError(400, "Add a subject.");
    const footer = [company.name, companyAddress(company.address as Record<string, string>), company.phone].filter(Boolean).join(" · ");
    // From the lights mailbox for a Christmas lights client (the line picked, else their latest quote or request), when one is connected.
    // The safety lock goes by the client's own brand: a line picked that isn't theirs is checked as
    // about no brand (both live), so picking a line can't get round a brand in test mode.
    const known = await brandFor(adminClient(c.env), companyId, { clientId: client.id });
    const brand = body.line ?? known;
    result = await sendEmail(c.env, { to, subject: body.subject, ...renderEmail({ companyName: company.name, logo: logoImage(appUrl(c), companyId, company.settings), text: body.body, footer }), replyTo: company.email ?? undefined, fromName: company.name, brand, ...checkedAs(body.line, known) }, companyId);
  } else {
    // The crew texts the client's own phone only, as from the field: no number typed in.
    to = (crew ? client.phone?.trim() : body.to || client.phone) || "";
    if (!to) throw new HttpError(400, `${client.display_name} has no phone number.`);
    // Their own phone, after they texted STOP. Another number (a spouse's, say) is the office's to
    // text, unless that number texted STOP itself.
    if (textsOffTo(client, to)) throw new HttpError(400, textsOffRefusal(client.display_name));
    if (await numberStopped(adminClient(c.env), companyId, to)) throw new HttpError(400, numberStoppedRefusal(to));
    if (body.body.length > 1600) throw new HttpError(400, "Texts are limited to 1,600 characters.");
    if (crew && !(await allow(c.env, `field-text:${userId}`, FIELD_TEXTS_PER_HOUR, 3600))) throw new HttpError(429, "That's a lot of texts in an hour. Wait a bit, or ask the office.");
    // From the line picked, else the one for the client's brand (their latest quote or request),
    // when texts go through Quo.
    // The safety lock goes by the client's own brand, as for email above.
    const known = await brandFor(adminClient(c.env), companyId, { clientId: client.id });
    const brand = body.line ?? known;
    const message = { to, company: companyId, ...(brand ? { brand } : {}), ...checkedAs(body.line, known) };
    // The crew's, as from the field: a number's first text says how to stop them (services/stopLine.ts).
    result = crew
      ? await textWithStopLine(adminClient(c.env), companyId, to, body.body, (text) => sendSms(c.env, { ...message, body: text }))
      : await sendSms(c.env, { ...message, body: body.body });
    await noteRefusedText(adminClient(c.env), client, to, result, companyId);
  }
  // The crew's text is written by the server, as from the field: they read messages but don't write
  // the business's texts themselves.
  const { data: row, error } = await (crew ? adminClient(c.env) : db)
    .from("messages")
    .insert({
      company_id: companyId, client_id: client.id, channel: body.channel, direction: "out", subject: body.channel === "email" ? body.subject : null,
      body: body.body, status: result.sent ? "sent" : "failed", external_id: result.id ?? null, line: result.line ?? null, sent_by: userId,
      recipients: [{ to, name: sentToClient(body.channel, to, client) ? client.display_name : to, ...(result.sent ? {} : { failed: true }) }],
    })
    .select("id")
    .single();
  if (error) throw dbError(error);
  // Held in test mode (Settings → Sending) is a refusal, not the provider failing.
  if (!result.sent) throw new HttpError(result.held ? 409 : 502, `${result.reason ?? "It wasn't sent."} The message was saved as failed on the client's timeline.`);
  return c.json({ id: row.id, sent: true, to });
});

/**
 * The office's "Texts" switch on a client or one of their contacts (services/textsOff.ts setTexts):
 * off for someone who asked by phone, by email, in person or in a text that wasn't the keyword,
 * saying how they asked; back on only because they asked for that, and never over a STOP Twilio has.
 * For owners, admins and the office. Recorded with who set it.
 */
messages.post("/clients/:id/texts", requireUser, requireCompany(OFFICE), async (c) => {
  const clientId = param(c, "id");
  const body = await readJson(
    c,
    z.object({
      on: z.boolean(),
      contact_id: uuid.optional(),
      how: z.enum(STOP_HOWS).optional(),
      note: z.string().trim().max(500).optional(),
    }),
  );
  if (!body.on && !body.how) throw new HttpError(400, "Say how they asked for texts to stop.");
  const admin = adminClient(c.env);
  const { data: who } = await admin.from("profiles").select("full_name").eq("user_id", c.var.userId).maybeSingle();
  try {
    return c.json(await setTexts(admin, { companyId: c.var.companyId, clientId, contactId: body.contact_id ?? null, on: body.on, how: body.how ?? null, note: body.note ?? null, by: c.var.userId, byName: who?.full_name ?? null }));
  } catch (error) {
    if (error instanceof TextsRefusal) throw new HttpError(400, error.message);
    throw error;
  }
});

/** Twilio's request signature: base64(HMAC-SHA1(auth token, URL + sorted form params)). */
export async function twilioSignature(token: string, url: string, params: Record<string, string>) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...mac));
}

/**
 * Incoming texts (set this URL as the Twilio number's messaging webhook). Twilio signs each request
 * with the Auth Token of the account the number is in, so whose text it is comes from which token
 * signed it: a company's own account (the one the request's AccountSid and To name, lib/twilio.ts
 * inboundAccounts), whose texts are that company's alone, or the server's, whose number every
 * company without its own shares. A request no known token signed is refused.
 */
messages.post("/webhooks/twilio", async (c) => {
  const form = Object.fromEntries((await c.req.formData()).entries()) as Record<string, string>;
  const admin = adminClient(c.env);
  const accounts = await inboundAccounts(c.env, admin, form);
  if (!accounts.length) throw new HttpError(501, "Texting isn't configured.");
  // Twilio signs the exact address it posts to: APP_URL, or one this instance had before a switch.
  const signature = c.req.header("x-twilio-signature") ?? "";
  const signedBy = async (base: string) => {
    for (const account of accounts) if (safeEqual(await twilioSignature(account.token, `${base}/api/webhooks/twilio`, form), signature)) return account;
    return null;
  };
  let account = await signedBy(appUrl(c));
  for (const base of account ? [] : (await addressHistory(c.env)).origins) account ??= await signedBy(base);
  if (!account) throw new HttpError(403, "Bad signature.");

  const from = phoneKey(form.From);
  const body = (form.Body ?? "").slice(0, 10_000);
  if (!from || !body) return c.text("<Response/>", 200, { "Content-Type": "text/xml" });
  // STOP or START: what Twilio itself acted on when it says (Advanced Opt-Out), else the words.
  const optOut = (form.OptOutType ?? "").toUpperCase();
  const word = optOut === "STOP" ? "stop" : optOut === "START" ? "start" : optOut ? null : smsKeyword(body);
  // Not the keyword, but words that plainly ask to stop ("please stop texting me"): honoured as one.
  // Twilio did nothing about it, so it's kept as a phrase, which the office can lift if they ask.
  const phrase = !optOut && !word && asksToStopTexts(body);
  const keyword = phrase ? "stop" : word;
  // Filed under the client or contact whose number it is, or kept as from an unknown number
  // (services/inboundTexts.ts), for the companies on the account that signed it.
  const touched = await receiveText(admin, { from: form.From!, body, sid: form.MessageSid ?? null, keyword, phrase }, account.companies);
  for (const company of touched) kickAutomations(c, company);
  return c.text("<Response/>", 200, { "Content-Type": "text/xml" });
});

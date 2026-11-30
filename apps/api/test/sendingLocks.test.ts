/**
 * The safety locks (Settings → Sending: core/sending.ts, lib/sending.ts, lib/notify.ts): while a
 * brand is in test mode, a company's emails and texts go only to the test list and the team, by
 * every way they can go (the main mailbox, the lights mailbox, the server's Resend, Mailpit, Quo, the
 * company's own Twilio, the server's Twilio); anything else is held without reaching any of them and
 * without saying sending is broken. The test site's lock keeps everything in test mode. Quo's lights
 * texts never go from the wash line. Texts coming in to Quo are kept on the same terms. And the
 * route that saves the settings: owners and admins only, a second yes to go live, never on a locked site.
 *
 * Stand-ins for the Supabase clients answer from the rows each test gives and keep what was asked;
 * the mail server is a stand-in; fetch records what reached Resend, Mailpit, Quo and Twilio.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { encryptJson } from "../src/lib/crypto";

// This file tests the locks themselves, so not the live business the other tests assume.
vi.unmock("../src/lib/sending");

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpcs: [] as Array<{ fn: string; args: any }>,
  smtp: [] as Array<{ username: unknown; to: unknown }>,
  broken: false,
}));
vi.mock("../src/lib/supabase", () => {
  const client = () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: "viewer" } }, error: null }) },
    rpc: async (fn: string, args: any) => {
      state.rpcs.push({ fn, args });
      // As the database does: the keys given are merged into settings.sending.
      if (fn === "set_sending_settings") {
        const company = (state.tables.companies ?? []).find((c) => c.id === args.p_company);
        if (company) company.settings.sending = { ...(company.settings.sending ?? {}), ...args.p_sending };
      }
      return { data: fn === "rate_limit_hit" ? true : null, error: null };
    },
    from: (table: string) => {
      const filters: Array<(row: Row) => boolean> = [];
      const rows = () => (state.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
      const answer = (data: unknown) => (state.broken && table === "companies" ? { data: null, error: { message: "database is down" } } : { data, error: null });
      const builder: Record<string, unknown> = {
        eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), chain),
        in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), chain),
        insert: (row: Row) => ((state.tables[table] ??= []).push(row), chain),
        maybeSingle: () => Promise.resolve(answer(rows()[0] ?? null)),
        then: (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(answer(rows())).then(resolve, reject),
      };
      const chain: Record<string, unknown> = new Proxy(builder, { get: (target, key) => (key in target ? target[key as string] : () => chain) });
      return chain;
    },
  });
  const user = client();
  const admin = client();
  return { userClient: () => user, adminClient: () => admin, publishableKey: () => "key" };
});
vi.mock("../src/lib/smtp", async (original) => ({
  ...(await original<typeof import("../src/lib/smtp")>()),
  smtpSend: async (settings: Record<string, unknown>, message: Record<string, any> | null) => {
    if (message) state.smtp.push({ username: settings.username, to: message.to });
    return { id: "<1@example.test>" };
  },
}));

const { sendEmail, sendProblem, sendSms } = await import("../src/lib/notify");
const { forgetSending } = await import("../src/lib/sending");
const { receiveQuoText } = await import("../src/routes/quo");
const { adminClient } = await import("../src/lib/supabase");
const { subjectOf } = await import("../src/services/sequences");
const { app } = await import("../src/app");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;
const withResend = { ...env, RESEND_API_KEY: "re_test", EMAIL_FROM: "app@oe.test" } as Env;
const withMailpit = { ...env, MAILPIT_URL: "http://localhost:56324" } as Env;
const withTwilio = { ...env, TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "twilio-token", TWILIO_FROM_NUMBER: "+15405550000" } as Env;

const CUSTOMER_EMAIL = "jane@customer.test";
const CUSTOMER_PHONE = "+14045551234";
const TEST_EMAIL = "will@oe.test";
const TEST_PHONE = "+14705550101";
const TEAM_EMAIL = "lexi@oe.test";
const TEAM_PHONE = "+14705550199";
const wash = { id: "PNwash", number: "+14044349990", name: "Main Wash Line" };
const lights = { id: "PNlights", number: "+14703007296", name: "Main Lighting Line" };

const smtpBox = (provider: string, from: string) => ({
  company_id: "", provider, status: "connected", settings: { preset: "gmail", kind: "smtp", host: "smtp.gmail.com", port: 465, security: "tls", username: from, from_email: from, from_name: null },
});

/** A company with its sending settings, its team (one person, and its own email and phone), and the integrations given. */
async function company(sending: Row | null, options: { mailbox?: boolean; lightsMailbox?: boolean; quo?: Row; twilio?: boolean } = {}) {
  const co = crypto.randomUUID();
  forgetSending(co);
  const integrations: Row[] = [];
  const secrets: Row[] = [];
  if (options.mailbox) {
    integrations.push({ ...smtpBox("email", "wash@oe.test"), company_id: co });
    secrets.push({ company_id: co, provider: "email", ciphertext: await encryptJson(env, { password: "fakeapppass0000" }) });
  }
  if (options.lightsMailbox) {
    integrations.push({ ...smtpBox("email_lights", "lights@oe.test"), company_id: co });
    secrets.push({ company_id: co, provider: "email_lights", ciphertext: await encryptJson(env, { password: "fakeapppass0000" }) });
  }
  if (options.quo) {
    integrations.push({ company_id: co, provider: "quo", status: "connected", settings: options.quo });
    secrets.push({ company_id: co, provider: "quo", ciphertext: await encryptJson(env, { api_key: "quo-key" }) });
  }
  if (options.twilio) {
    integrations.push({ company_id: co, provider: "twilio", status: "connected", external_account_id: "ACown", settings: { from_number: "+15405550111" } });
    secrets.push({ company_id: co, provider: "twilio", ciphertext: await encryptJson(env, { api_key: "own-token" }) });
  }
  // Added to what's there, so a test can have several companies side by side.
  const add = (table: string, rows: Row[]) => (state.tables[table] ??= []).push(...rows);
  add("companies", [{ id: co, name: "Outdoor Expert Cleaners LLC", email: "office@oe.test", phone: "+14705550100", settings: sending ? { sending } : {} }]);
  add("memberships", [
    { company_id: co, user_id: "u-lexi", active: true, role: "office", subcontractor_id: null },
    { company_id: co, user_id: "u-gone", active: false, role: "office", subcontractor_id: null },
    { company_id: co, user_id: "u-sub", active: true, role: "subcontractor", subcontractor_id: `sub-${co}` },
  ]);
  add("profiles", [{ user_id: "u-lexi", email: TEAM_EMAIL, phone: TEAM_PHONE }, { user_id: "u-gone", email: "gone@oe.test", phone: "+14705550188" }, { user_id: "u-sub", email: null, phone: null }]);
  // A sub with a sign-in: reached at the office's record of them. Another sub, without one, isn't on the team.
  add("subcontractors", [{ id: `sub-${co}`, company_id: co, email: "sam@subs.test", phone: "+14705550177" }, { id: `other-${co}`, company_id: co, email: "pat@subs.test", phone: "+14705550166" }]);
  add("integrations", integrations);
  add("integration_secrets", secrets);
  return co;
}

const TEST = { washing: "test", lights: "test", test_emails: [TEST_EMAIL], test_phones: [TEST_PHONE] };

/** What reached each service by fetch. */
function services() {
  const hits = { resend: 0, mailpit: 0, quo: [] as any[], twilio: [] as string[] };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === "api.resend.com") return (hits.resend++, Response.json({ id: "re-1" }));
    if (url.host === "localhost:56324") return (hits.mailpit++, Response.json({ ID: "mp-1" }));
    if (url.host === "api.quo.com") return (hits.quo.push(JSON.parse(String(init?.body))), Response.json({ data: { id: "quo-1" } }, { status: 202 }));
    if (url.host === "api.twilio.com") return (hits.twilio.push(url.pathname), Response.json({ sid: "SM1" }));
    return Response.json([]);
  });
  return hits;
}

const email = (to: string, brand?: "washing" | "lights") => ({ to, subject: "Your quote", text: "Hi", ...(brand ? { brand } : {}) });
/** The "emails / texts aren't going out" alarm being raised (a send that works clears it: p_ok true). */
const alarms = () => state.rpcs.filter((r) => r.fn === "note_sending" && r.args.p_ok === false);

afterEach(() => {
  vi.unstubAllGlobals();
  state.tables = {};
  state.rpcs = [];
  state.smtp = [];
  state.broken = false;
});

describe("an email while a brand is in test mode", () => {
  it("is held from a customer at the main mailbox: not sent, said in plain words, and no alarm", async () => {
    const co = await company(TEST, { mailbox: true });
    const result = await sendEmail(env, email(CUSTOMER_EMAIL, "washing"), co);
    expect(result).toEqual({ sent: false, held: true, reason: expect.stringMatching(/^Held: Washing is in test mode, so emails only go to the test list and the team/) });
    expect(state.smtp).toEqual([]);
    expect(alarms()).toEqual([]);
    expect(sendProblem(result)).toBe("held");
  });

  it("goes to the test list and the team, matched however they're typed", async () => {
    const co = await company(TEST, { mailbox: true });
    expect((await sendEmail(env, email(" WILL@oe.test", "washing"), co)).sent).toBe(true);
    expect((await sendEmail(env, email(TEAM_EMAIL, "lights"), co)).sent).toBe(true);
    // The business's own address counts as the team.
    expect((await sendEmail(env, email("office@oe.test"), co)).sent).toBe(true);
    // So does a sub with a sign-in, at their record's address.
    expect((await sendEmail(env, email("sam@subs.test"), co)).sent).toBe(true);
    // Someone no longer on the team doesn't, nor a sub without a sign-in.
    expect((await sendEmail(env, email("gone@oe.test", "washing"), co)).held).toBe(true);
    expect((await sendEmail(env, email("pat@subs.test", "washing"), co)).held).toBe(true);
    expect(state.smtp.map((s) => s.to)).toEqual([" WILL@oe.test", TEAM_EMAIL, "office@oe.test", "sam@subs.test"]);
  });

  it("is held before the lights mailbox, and goes once that brand is live", async () => {
    const co = await company({ ...TEST, washing: "live" }, { mailbox: true, lightsMailbox: true });
    expect((await sendEmail(env, email(CUSTOMER_EMAIL, "lights"), co)).reason).toMatch(/^Held: Christmas lights is in test mode/);
    expect(state.smtp).toEqual([]);
    expect((await sendEmail(env, email(CUSTOMER_EMAIL, "washing"), co)).sent).toBe(true);
    expect(state.smtp.map((s) => s.username)).toEqual(["wash@oe.test"]);
    state.smtp = [];
    const both = await company({ ...TEST, washing: "live", lights: "live" }, { mailbox: true, lightsMailbox: true });
    expect((await sendEmail(env, email(CUSTOMER_EMAIL, "lights"), both)).sent).toBe(true);
    expect(state.smtp.map((s) => s.username)).toEqual(["lights@oe.test"]);
  });

  it("about no brand goes to customers only once both brands are live", async () => {
    const co = await company({ ...TEST, washing: "live" }, { mailbox: true });
    expect((await sendEmail(env, email(CUSTOMER_EMAIL), co)).reason).toMatch(/^Held: Sending is in test mode/);
    const both = await company({ ...TEST, washing: "live", lights: "live" }, { mailbox: true });
    expect((await sendEmail(env, email(CUSTOMER_EMAIL), both)).sent).toBe(true);
  });

  it("never reaches the server's Resend or Mailpit either", async () => {
    const hits = services();
    const co = await company(TEST);
    expect((await sendEmail(withResend, email(CUSTOMER_EMAIL, "washing"), co)).held).toBe(true);
    expect((await sendEmail(withMailpit, email(CUSTOMER_EMAIL, "washing"), co)).held).toBe(true);
    expect(hits).toMatchObject({ resend: 0, mailpit: 0 });
    expect((await sendEmail(withResend, email(TEST_EMAIL, "washing"), co)).sent).toBe(true);
    expect((await sendEmail(withMailpit, email(TEST_EMAIL, "washing"), co)).sent).toBe(true);
    expect(hits).toMatchObject({ resend: 1, mailpit: 1 });
    expect(alarms()).toEqual([]);
  });

  it("is held when nothing is saved, or the settings can't be read", async () => {
    services();
    const none = await company(null, { mailbox: true });
    expect((await sendEmail(env, email(CUSTOMER_EMAIL, "washing"), none)).held).toBe(true);
    const co = await company({ ...TEST, washing: "live", lights: "live" }, { mailbox: true });
    state.broken = true;
    expect((await sendEmail(env, email(CUSTOMER_EMAIL, "washing"), co)).held).toBe(true);
    expect(state.smtp).toEqual([]);
  });

  it("from no company (the server's own sign-in links) isn't held", async () => {
    const hits = services();
    expect((await sendEmail(withResend, email(CUSTOMER_EMAIL))).sent).toBe(true);
    expect(hits.resend).toBe(1);
  });
});

describe("the test site's lock", () => {
  it("holds everything but the test list and the team, whatever is saved", async () => {
    const hits = services();
    const locked = { ...withResend, SENDING_LOCK: "test" } as Env;
    const co = await company({ ...TEST, washing: "live", lights: "live" });
    expect((await sendEmail(locked, email(CUSTOMER_EMAIL, "washing"), co)).held).toBe(true);
    expect((await sendSms({ ...withTwilio, SENDING_LOCK: "test" } as Env, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing" }, co)).held).toBe(true);
    expect((await sendEmail(locked, email(TEST_EMAIL, "washing"), co)).sent).toBe(true);
    expect(hits).toMatchObject({ resend: 1, twilio: [] });
  });
});

describe("a text while a brand is in test mode", () => {
  it("is held from a customer before Quo, and goes to the test phones and the team", async () => {
    const hits = services();
    const co = await company(TEST, { quo: { lines: { washing: wash, lights } } });
    const held = await sendSms(env, { to: CUSTOMER_PHONE, body: "Your quote", brand: "washing" }, co);
    expect(held).toEqual({ sent: false, held: true, reason: expect.stringMatching(/^Held: Washing is in test mode, so texts only go to the test list and the team/) });
    expect(hits.quo).toEqual([]);
    expect((await sendSms(env, { to: "(470) 555-0101", body: "Hi", brand: "lights" }, co)).sent).toBe(true);
    expect((await sendSms(env, { to: TEAM_PHONE, body: "Hi", brand: "washing" }, co)).sent).toBe(true);
    // The business's own phone is the team's too.
    expect((await sendSms(env, { to: "(470) 555-0100", body: "Hi" }, co)).sent).toBe(true);
    expect(hits.quo.map((q) => q.from)).toEqual(["PNlights", "PNwash", "PNwash"]);
    expect(alarms()).toEqual([]);
  });

  it("is held the same when the company is given as whose account (a text sent by hand)", async () => {
    const hits = services();
    const co = await company(TEST, { quo: { lines: { washing: wash } } });
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi", company: co, brand: "washing" })).held).toBe(true);
    expect(hits.quo).toEqual([]);
  });

  it("is held before the company's own Twilio, the server's, and Mailpit", async () => {
    const hits = services();
    const own = await company(TEST, { twilio: true });
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing" }, own)).held).toBe(true);
    const plain = await company(TEST);
    expect((await sendSms(withTwilio, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing" }, plain)).held).toBe(true);
    expect((await sendSms(withMailpit, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing" }, plain)).held).toBe(true);
    expect(hits).toMatchObject({ twilio: [], mailpit: 0 });
    expect(await sendSms(env, { to: TEST_PHONE, body: "Hi", brand: "washing" }, own)).toMatchObject({ sent: true });
    expect((await sendSms(withTwilio, { to: TEST_PHONE, body: "Hi", brand: "washing" }, plain)).sent).toBe(true);
    expect(hits.twilio).toEqual(["/2010-04-01/Accounts/ACown/Messages.json", "/2010-04-01/Accounts/AC123/Messages.json"]);
    expect(alarms()).toEqual([]);
  });

  it("goes to customers once its brand is live", async () => {
    const hits = services();
    const co = await company({ ...TEST, lights: "live" }, { quo: { lines: { washing: wash, lights } } });
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi", brand: "lights" }, co)).sent).toBe(true);
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing" }, co)).held).toBe(true);
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi" }, co)).held).toBe(true);
    expect(hits.quo).toHaveLength(1);
  });
});

describe("Quo's line for a brand", () => {
  it("is never the other brand's: a lights text with no lights line isn't sent, and isn't an alarm", async () => {
    const hits = services();
    const co = await company({ ...TEST, washing: "live", lights: "live" }, { quo: { lines: { washing: wash } } });
    const result = await sendSms(env, { to: CUSTOMER_PHONE, body: "Your lights quote", brand: "lights" }, co);
    expect(result.sent).toBe(false);
    expect(result.reason).toMatch(/christmas lights line isn't set up in Apps → Quo, and these texts never go from the wash line/);
    expect(sendProblem(result)).toBe("unset");
    expect(hits.quo).toEqual([]);
    expect(alarms()).toEqual([]);
    // A text about no brand goes from whichever line there is.
    const onlyLights = await company({ ...TEST, washing: "live", lights: "live" }, { quo: { lines: { lights } } });
    expect(await sendSms(env, { to: CUSTOMER_PHONE, body: "Your code" }, onlyLights)).toMatchObject({ sent: true, line: "lights" });
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Your wash quote", brand: "washing" }, onlyLights)).reason).toMatch(/washing line isn't set up/);
  });
});

describe("a text that comes in to Quo", () => {
  const text = (from: string, phoneNumberId: string) => ({ id: "msg-1", from, text: "Yes please", phoneNumberId });
  const filed = () => state.rpcs.filter((r) => r.fn !== "note_sending").length + (state.tables.messages?.length ?? 0) + (state.tables.unknown_texts?.length ?? 0);

  it("from a customer to a line in test mode is dropped, and kept from the test phones and the team", async () => {
    const co = await company({ ...TEST, washing: "live" }, { quo: { lines: { washing: wash, lights } } });
    const settings = { lines: { washing: wash, lights } };
    const admin = adminClient(env);
    expect(await receiveQuoText(env, admin, co, settings, text(CUSTOMER_PHONE, "PNlights"))).toBe(false);
    expect(filed()).toBe(0);
    expect(await receiveQuoText(env, admin, co, settings, text(TEST_PHONE, "PNlights"))).toBe(true);
    expect(await receiveQuoText(env, admin, co, settings, text(TEAM_PHONE, "PNlights"))).toBe(true);
    // Washing is live: its line keeps a customer's text.
    expect(await receiveQuoText(env, admin, co, settings, text(CUSTOMER_PHONE, "PNwash"))).toBe(true);
    // A line that's neither brand's counts as both.
    expect(await receiveQuoText(env, admin, co, settings, text(CUSTOMER_PHONE, "PNother"))).toBe(false);
  });
});

describe("a line or mailbox picked by hand", () => {
  it("is checked as the client's brand only when it agrees: else both brands must be live", async () => {
    const hits = services();
    const co = await company({ ...TEST, washing: "live" }, { quo: { lines: { washing: wash, lights } }, mailbox: true });
    // The wash line picked for a Christmas lights client (lockBrand null): held while lights is in test.
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing", lockBrand: null }, co)).held).toBe(true);
    expect((await sendEmail(env, { ...email(CUSTOMER_EMAIL, "washing"), lockBrand: null }, co)).held).toBe(true);
    expect(hits.quo).toEqual([]);
    expect(state.smtp).toEqual([]);
    // Picked and agreeing: goes.
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "Hi", brand: "washing", lockBrand: "washing" }, co)).sent).toBe(true);
  });
});

describe("a route where staff pick the line", () => {
  const VIEWER = "viewer";
  async function seed(role: string) {
    const co = await company({ ...TEST, washing: "live" }, { quo: { lines: { washing: wash, lights } } });
    state.tables.memberships!.push({ company_id: co, user_id: VIEWER, active: true, role, role_id: null });
    state.tables.clients = [
      { id: "11111111-1111-4111-8111-111111111111", company_id: co, display_name: "Jane Lights", phone: CUSTOMER_PHONE, email: CUSTOMER_EMAIL, sms_opt_out_at: null },
      { id: "22222222-2222-4222-8222-222222222222", company_id: co, display_name: "Joe Wash", phone: "+14045559876", email: "joe@customer.test", sms_opt_out_at: null },
    ];
    state.tables.quotes = [
      { company_id: co, client_id: "11111111-1111-4111-8111-111111111111", is_template: false, brand: "lights", lines: [] },
      { company_id: co, client_id: "22222222-2222-4222-8222-222222222222", is_template: false, brand: null, lines: [{ name: "House Washing" }] },
    ];
    return co;
  }
  const post = (co: string, path: string, body: unknown) =>
    app.request(`/api${path}`, { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": co, "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);

  it("Messages: the wash line can't text a Christmas lights client while lights is in test", async () => {
    const hits = services();
    const co = await seed("office");
    const res = await post(co, "/messages/send", { client_id: "11111111-1111-4111-8111-111111111111", channel: "sms", body: "Hi", line: "washing" });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain("Held:");
    expect(hits.quo).toEqual([]);
    // A washing client from the wash line goes.
    const ok = await post(co, "/messages/send", { client_id: "22222222-2222-4222-8222-222222222222", channel: "sms", body: "Hi", line: "washing" });
    expect(ok.status).toBe(200);
    expect(hits.quo.map((q) => q.from)).toEqual(["PNwash"]);
  });

  it("field texts: picking the wash line for a lights client is held the same", async () => {
    const hits = services();
    const co = await seed("field_crew");
    const res = await post(co, "/field/text", { client_id: "11111111-1111-4111-8111-111111111111", brand: "washing", body: "Running late" });
    expect(res.status).toBe(409);
    expect(hits.quo).toEqual([]);
  });
});

describe("a follow-up sequence's brand", () => {
  it("is never guessed: a lights job with no quote is lights, and one that says nothing is no brand", async () => {
    const co = await company({ ...TEST, washing: "live" });
    state.tables.jobs = [
      { id: "job-lights", company_id: co, client_id: "c1", quote: null, lines: [{ name: "Bush Lighting Package" }] },
      { id: "job-blank", company_id: co, client_id: "c2", quote: null, lines: [] },
      { id: "job-quote", company_id: co, client_id: "c3", quote: { brand: null, lines: [] }, lines: [] },
    ];
    const admin = adminClient(env);
    expect(await subjectOf(admin, co, "job", "job-lights")).toEqual({ clientId: "c1", brand: "lights" });
    expect(await subjectOf(admin, co, "job", "job-blank")).toEqual({ clientId: "c2", brand: null });
    // A quote with no brand and no lines says nothing either (it used to be taken for washing).
    expect(await subjectOf(admin, co, "job", "job-quote")).toEqual({ clientId: "c3", brand: null });
    // So with washing live and lights in test, the run's text to the customer is held either way.
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "How did we do?", brand: "lights" }, co)).held).toBe(true);
    expect((await sendSms(env, { to: CUSTOMER_PHONE, body: "How did we do?", brand: null }, co)).held).toBe(true);
  });
});

describe("the server's lock, set to anything but off or live", () => {
  it("still locks the site (a typo errs on the safe side)", async () => {
    const co = await company({ ...TEST, washing: "live", lights: "live" }, { mailbox: true });
    expect((await sendEmail({ ...env, SENDING_LOCK: "true" } as Env, email(CUSTOMER_EMAIL, "washing"), co)).held).toBe(true);
    forgetSending(co);
    expect((await sendEmail({ ...env, SENDING_LOCK: "off" } as Env, email(CUSTOMER_EMAIL, "washing"), co)).sent).toBe(true);
  });
});

describe("saving Settings → Sending", () => {
  const VIEWER = "viewer";
  async function seed(role: string, sending: Row = TEST) {
    const co = await company(sending);
    state.tables.memberships!.push({ company_id: co, user_id: VIEWER, active: true, role, role_id: null });
    state.tables.automation_rules = [
      { company_id: co, name: "Quote follow-up", enabled: true, actions: [{ type: "send_email" }, { type: "send_sms" }] },
      { company_id: co, name: "Tag new clients", enabled: true, actions: [{ type: "add_tag" }] },
    ];
    state.tables.sequences = [{ company_id: co, name: "New lead texts", enabled: true, brand: "washing" }];
    state.tables.campaigns = [];
    vi.stubGlobal("fetch", async () => Response.json([]));
    return co;
  }
  const call = (co: string, method: string, body?: unknown, e: Env = env) =>
    app.request("/api/settings/sending", { method, headers: { Authorization: "Bearer token", "X-Company-Id": co, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, e);
  const saved = (co: string) => state.tables.companies!.find((c) => c.id === co)!.settings.sending;

  it("shows owners and admins the lists and what would start going out", async () => {
    const co = await seed("owner");
    const res = await call(co, "GET");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      washing: "test", lights: "test", locked: false, test_emails: [TEST_EMAIL], test_phones: [TEST_PHONE],
      going_out: { automations: [{ name: "Quote follow-up", by: ["email", "text"] }], sequences: [{ name: "New lead texts", brand: "washing" }], campaigns: [] },
      // Who always gets them: the business's own email and phone, the active team, and a sub with a sign-in.
      team: { emails: ["office@oe.test", TEAM_EMAIL, "sam@subs.test"], phones: ["+14705550100", TEAM_PHONE, "+14705550177"] },
    });
  });

  it("shows the rest of the team only whether each brand is in test mode", async () => {
    const co = await seed("field_crew");
    expect(await (await call(co, "GET")).json()).toEqual({ washing: "test", lights: "test", locked: false });
  });

  it("is for owners and admins only", async () => {
    const co = await seed("office");
    expect((await call(co, "PUT", { washing: "live", confirm_live: true })).status).toBe(403);
    expect(saved(co).washing).toBe("test");
  });

  it("switches a brand live only with the second yes, and keeps a record", async () => {
    const co = await seed("admin");
    const unconfirmed = await call(co, "PUT", { washing: "live" });
    expect(unconfirmed.status).toBe(400);
    expect((await unconfirmed.json()).error ?? "").toMatch(/Confirm that washing should start texting and emailing customers/);
    expect(saved(co).washing).toBe("test");
    const res = await call(co, "PUT", { washing: "live", confirm_live: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ washing: "live", lights: "test" });
    expect(saved(co)).toMatchObject({ washing: "live", lights: "test", test_emails: [TEST_EMAIL], changed_by: VIEWER });
    expect(state.tables.activity).toEqual([expect.objectContaining({ verb: "company.sending", summary: "Washing switched live: texts and emails go to customers" })]);
    // Back to test needs no second yes.
    expect((await call(co, "PUT", { washing: "test" })).status).toBe(200);
    expect(saved(co).washing).toBe("test");
  });

  it("saves the test lists as typed, and says what's wrong with them", async () => {
    const co = await seed("owner");
    const res = await call(co, "PUT", { test_emails: "Will@OE.test\nlexi@oe.test", test_phones: "(470) 555-0102" });
    expect(res.status).toBe(200);
    expect(saved(co)).toMatchObject({ test_emails: ["will@oe.test", "lexi@oe.test"], test_phones: ["+14705550102"], washing: "test" });
    const bad = await call(co, "PUT", { test_phones: "call me" });
    expect(bad.status).toBe(400);
    expect(saved(co).test_phones).toEqual(["+14705550102"]);
  });

  it("can never switch live on the test site", async () => {
    const locked = { ...env, SENDING_LOCK: "test" } as Env;
    const co = await seed("owner");
    const res = await call(co, "PUT", { lights: "live", confirm_live: true }, locked);
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("This is the test site: it can never send to customers.");
    expect(saved(co).lights).toBe("test");
    expect(await (await call(co, "GET", undefined, locked)).json()).toMatchObject({ locked: true, washing: "test", lights: "test" });
    // The lists still change there.
    expect((await call(co, "PUT", { test_phones: ["4705550103"] }, locked)).status).toBe(200);
  });
});

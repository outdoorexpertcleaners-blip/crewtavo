/**
 * Answering a HELP text that came in on a Quo line (services/helpReply.ts): once, from the line it
 * came to, in the brand's name; never to a number that texted STOP; at most once a day to a number on
 * a line; nothing kept for a text test mode held; the answer on the client's timeline. The database
 * is a stand-in that answers from the rows each test gives and keeps what's written; sending and the
 * limiter are stand-ins too.
 */
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import type { SendResult } from "../src/lib/notify";
import type { Db } from "../src/lib/supabase";
import { answerHelp, helpReplyFor, type HelpDeps } from "../src/services/helpReply";

const env = {} as Env;
const CO = "11111111-1111-4111-8111-111111111111";

const company = {
  name: "Outdoor Expert Cleaners LLC",
  phone: "+14705675465",
  email: "outdoorexpertcleaners@gmail.com",
  settings: { big_proposal: { brands: { lights: { name: "Outdoor Expert Lighting", phone: "(470) 380-0987", email: "" } } } },
};

interface State {
  stops: string[];
  clients: Array<{ id: string; company_id: string; phone: string; display_name: string }>;
  contacts: Array<{ client_id: string; company_id: string; name: string; phone: string }>;
  messages: Array<Record<string, any>>;
  told: string[];
}

const fresh = (over: Partial<State> = {}): State => ({ stops: [], clients: [], contacts: [], messages: [], told: [], ...over });

/** Enough of supabase-js for helpReply: select/eq/not/ilike/limit/maybeSingle, insert and upsert. */
function fakeDb(state: State): Db {
  const from = (table: string) => {
    let op = "select";
    let row: any = null;
    let single = false;
    const eq: Record<string, unknown> = {};
    const answer = () => {
      if (table === "companies") return { data: single ? company : [company], error: null };
      if (table === "sms_stops") return { data: state.stops.includes(String(eq.phone_key)) ? [{ phone_key: eq.phone_key }] : [], error: null };
      if (table === "clients") return { data: state.clients.filter((c) => c.company_id === eq.company_id), error: null };
      if (table === "client_contacts") return { data: state.contacts.filter((c) => c.company_id === eq.company_id), error: null };
      if (table === "messages") return (state.messages.push(row), { data: null, error: null });
      if (table === "sms_told") return (state.told.push(row.phone_key), { data: null, error: null });
      return { data: [], error: null };
    };
    const chain: any = {
      select: () => chain,
      eq: (k: string, v: unknown) => ((eq[k] = v), chain),
      not: () => chain,
      ilike: () => chain,
      limit: () => chain,
      in: () => chain,
      maybeSingle: () => ((single = true), chain),
      insert: (r: any) => ((op = "insert"), (row = r), chain),
      upsert: (r: any) => ((op = "upsert"), (row = r), chain),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(answer()).then(resolve, reject),
    };
    void op;
    return chain;
  };
  return { from } as unknown as Db;
}

/** A send that records what it was asked, and a limiter that lets each key through once. */
function deps(result: SendResult = { sent: true, id: "AC1", line: "washing" }) {
  const sent: Array<{ to: string; body: string; brand: string }> = [];
  const seen = new Set<string>();
  const d: HelpDeps = {
    send: async (_env, message) => (sent.push(message), { ...result, line: message.brand }),
    allow: async (_env, key) => (seen.has(key) ? false : (seen.add(key), true)),
  };
  return { d, sent, seen };
}

describe("a HELP text on a Quo line", () => {
  it("is answered once from the line it came to, in the brand's name", async () => {
    const state = fresh({ clients: [{ id: "cl-1", company_id: CO, phone: "(404) 555-0123", display_name: "Jane Doe" }] });
    const { d, sent } = deps();
    expect(await answerHelp(env, fakeDb(state), CO, { from: "+14045550123", body: "help", line: "washing" }, d)).toBe("sent");
    expect(sent).toEqual([{ to: "+14045550123", brand: "washing", body: "Outdoor Expert Cleaners: for help call or text (470) 567-5465 or email outdoorexpertcleaners@gmail.com. Msg & data rates may apply. Reply STOP to opt out." }]);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({ company_id: CO, client_id: "cl-1", channel: "sms", direction: "out", status: "sent", line: "washing", external_id: "AC1" });
    expect(state.told).toEqual(["4045550123"]);
  });

  it("says the lighting brand's name and number on the lighting line, the company's email when the brand has none", () => {
    expect(helpReplyFor(company, "lights")).toBe("Outdoor Expert Lighting: for help call or text (470) 380-0987 or email outdoorexpertcleaners@gmail.com. Msg & data rates may apply. Reply STOP to opt out.");
  });

  it("is answered at most once a day to a number on a line", async () => {
    const state = fresh();
    const { d, sent } = deps();
    const db = fakeDb(state);
    expect(await answerHelp(env, db, CO, { from: "+14045550123", body: "HELP", line: "lights" }, d)).toBe("sent");
    expect(await answerHelp(env, db, CO, { from: "(404) 555-0123", body: "INFO", line: "lights" }, d)).toBe("limited");
    expect(await answerHelp(env, db, CO, { from: "+14045550123", body: "HELP", line: "washing" }, d)).toBe("sent");
    expect(sent.map((s) => s.brand)).toEqual(["lights", "washing"]);
  });

  it("isn't answered to a number that texted STOP", async () => {
    const state = fresh({ stops: ["4045550123"] });
    const { d, sent, seen } = deps();
    expect(await answerHelp(env, fakeDb(state), CO, { from: "+14045550123", body: "HELP", line: "washing" }, d)).toBe("stopped");
    expect(sent).toHaveLength(0);
    expect(seen.size).toBe(0);
  });

  it("isn't answered when it isn't the whole message, or came to a line that's neither brand's", async () => {
    const { d, sent } = deps();
    const db = fakeDb(fresh());
    expect(await answerHelp(env, db, CO, { from: "+14045550123", body: "Can you help with my gutters?", line: "washing" }, d)).toBe("not_help");
    expect(await answerHelp(env, db, CO, { from: "+14045550123", body: "HELP", line: null }, d)).toBe("no_line");
    expect(sent).toHaveLength(0);
  });

  it("keeps nothing when test mode held it", async () => {
    const state = fresh({ clients: [{ id: "cl-1", company_id: CO, phone: "4045550123", display_name: "Jane Doe" }] });
    const { d } = deps({ sent: false, held: true, reason: "test mode" });
    expect(await answerHelp(env, fakeDb(state), CO, { from: "+14045550123", body: "HELP", line: "washing" }, d)).toBe("not_sent");
    expect(state.messages).toHaveLength(0);
    expect(state.told).toHaveLength(0);
  });

  it("goes on a contact's client's timeline when the number is a contact's", async () => {
    const state = fresh({ contacts: [{ client_id: "cl-2", company_id: CO, name: "Sam (spouse)", phone: "404-555-0123" }] });
    const { d } = deps();
    expect(await answerHelp(env, fakeDb(state), CO, { from: "+14045550123", body: "help", line: "washing" }, d)).toBe("sent");
    expect(state.messages.map((m) => m.client_id)).toEqual(["cl-2"]);
  });
});

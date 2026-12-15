/**
 * Leads from Facebook Lead Ads through Zapier (routes/leadsInbound.ts): the lead key opens only
 * POST /api/leads/inbound, for its own business; a lead is read loosely and handed to
 * public.inbound_lead (acted out here; supabase/tests/lead_keys_test.sql tests the database's side:
 * matching by phone then email, the request, once per lead id); a lead sent twice makes nothing new;
 * and the owners' and admins' side of the key; and an AI phone booking's address, checked on the map
 * while Zapier waits (the map is acted out: found, not found, no answer in time). The database is
 * in memory (fixtures/memoryDb.ts).
 * Every name here is made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/lib/recovery";
import { cfImportSkip, loadContext } from "../src/services/automations";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  who: { sub: "viewer" } as Record<string, unknown>,
  /** What the map says about an address, and every address it was asked about. */
  lookUp: null as unknown as (address: string) => Promise<unknown>,
  looked: [] as string[],
  asked: [] as Array<{ query: string; number: string | null; state: string | null }>,
}));
vi.mock("../src/services/external", async (original) => ({
  ...(await original<typeof import("../src/services/external")>()),
  geocodeAddress: async () => null,
  lookUpAddress: (address: string) => {
    world.looked.push(address);
    return world.lookUp(address);
  },
  // The street check: what world.lookUp says, as findStreet gives it (a hit with `streetOnly` has no spot).
  findStreet: (address: { query: string; number: string | null; state: string | null }) => {
    world.looked.push(address.query);
    world.asked.push(address);
    return Promise.resolve(world.lookUp(address.query)).then((hit) => {
      if (typeof hit === "string") return hit;
      const { streetOnly, ...spot } = hit as Record<string, unknown> & { street?: string };
      return { street: spot.street ?? "", spot: streetOnly ? null : spot };
    });
  },
}));
vi.mock("../src/lib/supabase", async () => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { adminClient: () => memoryClient(() => world.db), userClient: () => memoryClient(() => world.db, () => world.who), publishableKey: () => "key" };
});
const { app } = await import("../src/app");
const { adminClient } = await import("../src/lib/supabase");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;
const CO = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";
const LEAD_KEY = "oel_leadkeyleadkeyleadkeyleadkeyleadkey1234";
const IMPORT_KEY = "oei_importkeyimportkeyimportkeyimportkey12";

/** What inbound_lead was asked, acted out: a new request, or the first one again for a lead id it has seen. */
const asked: Row[] = [];
function seed(role = "owner") {
  asked.length = 0;
  world.who = { sub: "viewer" };
  world.db = memoryDb({
    memberships: [{ company_id: CO, user_id: "viewer", active: true, role, role_id: null, subcontractor_id: null }],
    companies: [{ id: CO, timezone: "America/New_York", settings: {} }, { id: OTHER, timezone: "America/New_York", settings: {} }],
    lead_keys: [], import_keys: [], requests: [], activity: [], notifications: [],
    clients: [{ id: "client-1", company_id: CO, display_name: "Ava Testwash" }],
    properties: [],
  });
  world.looked = [];
  world.asked = [];
  world.lookUp = async () => "none";
  const seen = new Map<string, Row>();
  world.db.rpc.inbound_lead = (args) => {
    asked.push(args);
    const first = args.p_external_id ? seen.get(`${args.p_company}:${args.p_external_id}`) : undefined;
    if (first) return { ...first, duplicate: true, new_property: false };
    // The client's property at that street, or a new one; with no street, the client's first.
    const address = (args.p_address ?? {}) as Row;
    const properties = world.db.tables.properties!;
    let property = properties.find((p) => p.client_id === "client-1" && (!address.line1 || p.line1 === address.line1));
    const newProperty = !property && Boolean(address.line1);
    if (newProperty) {
      property = { id: `property-${properties.length + 1}`, company_id: args.p_company, client_id: "client-1", line1: address.line1, line2: null, city: address.city ?? null, region: address.region ?? null, postal_code: address.postal_code ?? null, country: null, lat: null, lng: null, located_by: null };
      properties.push(property);
    }
    const made = { request_id: `request-${asked.length}`, client_id: "client-1", property_id: property?.id ?? null, number: 1000 + asked.length, duplicate: false, matched: false, new_property: newProperty };
    world.db.tables.requests!.push({ id: made.request_id, company_id: args.p_company, client_id: "client-1", property_id: made.property_id, details: args.p_details });
    if (args.p_external_id) seen.set(`${args.p_company}:${args.p_external_id}`, made);
    return made;
  };
}
beforeEach(() => seed());

async function withLeadKey(companyId = CO) {
  world.db.tables.lead_keys!.push({ id: "lkey-1", company_id: companyId, key_hash: await sha256Hex(LEAD_KEY), hint: LEAD_KEY.slice(-4), last_used_at: null });
}

const call = (path: string, auth: string, init: { method?: string; body?: unknown; raw?: string } = {}) =>
  app.request(path, {
    method: init.method ?? "GET",
    headers: { Authorization: auth, "X-Company-Id": CO, "Content-Type": "application/json" },
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  }, env);
const send = (body: unknown, key = LEAD_KEY) => {
  world.who = {};
  return call("/api/leads/inbound", `Bearer ${key}`, { method: "POST", body });
};

const FACEBOOK = {
  id: "fb-lead-1", "First Name": "Jane", "Last Name": "Sample", "Phone Number": "(404) 555-0123", email: "jane@example.com",
  street_address: "10 Test Way", city: "Milton", zip_code: "30004", brand: "washing", campaign_name: "Spring wash", ad_name: "Roof video",
  form_name: "Quote form", services: "House washing, Roof cleaning", "what_is_the_best_time_to_call?": "Evenings",
};

describe("a lead sent in with the lead key", () => {
  it("comes in as a request in the brand's Inbound stage, from Facebook unless it says otherwise", async () => {
    await withLeadKey();
    const res = await send(FACEBOOK);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ request_id: "request-1", client_id: "client-1", duplicate: false, reference: 1001 });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      p_company: CO, p_name: "Jane Sample", p_email: "jane@example.com", p_phone: "(404) 555-0123", p_brand: "washing", p_lead_source: "Facebook",
      p_external_id: "fb-lead-1", p_title: "House washing, Roof cleaning", p_address: { line1: "10 Test Way", city: "Milton", postal_code: "30004" },
      p_answers: { "what_is_the_best_time_to_call?": "Evenings" },
    });
    expect(asked[0]!.p_details).toContain('Came in from Facebook: campaign "Spring wash", ad "Roof video", form "Quote form".');
    expect(world.db.tables.lead_keys![0]!.last_used_at).toBeTruthy();
  });

  it("an AI receptionist call: the name the caller gave, tidied, and the email it heard", async () => {
    await withLeadKey();
    const res = await send({
      full_name: "ava testwash", phone: "+14045550185", email: "ava dot testwash at gmail dot com", street: "5 Test Ln", city: "Milton", state: "GA",
      brand: "washing", source: "AI receptionist", services: "House washing", message: "Estimate booked by the AI receptionist.", external_id: "ai-booking-1",
    });
    expect(res.status).toBe(201);
    expect(asked[0]).toMatchObject({
      p_name: "Ava Testwash", p_email: "ava.testwash@gmail.com", p_phone: "+14045550185", p_lead_source: "AI receptionist", p_title: "House washing",
      p_address: { line1: "5 Test Ln", city: "Milton", region: "GA" }, p_external_id: "ai-booking-1",
    });
    // "Unknown caller" isn't a name: inbound_lead then keeps whoever has the phone, or calls a new client by it.
    await send({ full_name: "Unknown caller", phone: "+14045550186", brand: "washing", source: "AI receptionist", external_id: "ai-call-2" });
    expect(asked[1]).toMatchObject({ p_name: "", p_phone: "+14045550186" });
  });

  it("makes nothing new for a lead it already has, and says which request it is", async () => {
    await withLeadKey();
    await send(FACEBOOK);
    const again = await send(FACEBOOK);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ request_id: "request-1", client_id: "client-1", duplicate: true, reference: 1001 });
  });

  it("says what's missing: the brand, or a way to reach them", async () => {
    await withLeadKey();
    const noBrand = await send({ ...FACEBOOK, brand: undefined });
    expect(noBrand.status).toBe(400);
    expect((await noBrand.json()).error).toContain("brand");
    const noContact = await send({ full_name: "Nobody", brand: "lights" });
    expect(noContact.status).toBe(400);
    world.who = {};
    const notJson = await call("/api/leads/inbound", `Bearer ${LEAD_KEY}`, { method: "POST", raw: "first_name=Jane" });
    expect(notJson.status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("is for the key's own business, whatever business the request names", async () => {
    await withLeadKey(OTHER);
    expect((await send(FACEBOOK)).status).toBe(201);
    expect(asked[0]!.p_company).toBe(OTHER);
  });

  it("not with a wrong or turned-off key, another key, or a sign-in", async () => {
    expect((await send(FACEBOOK)).status).toBe(401);
    expect((await send(FACEBOOK, IMPORT_KEY)).status).toBe(401);
    expect((await call("/api/leads/inbound", "Bearer signed-in-token", { method: "POST", body: FACEBOOK })).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it("the key opens nothing else", async () => {
    await withLeadKey();
    world.who = {};
    for (const path of ["/api/leads/key", "/api/import/cf-ghl/key", "/api/off-site/backups"]) {
      expect((await call(path, `Bearer ${LEAD_KEY}`)).status, path).toBe(401);
    }
    world.who = {};
    expect((await call("/api/import/cf-ghl", `Bearer ${LEAD_KEY}`, { method: "POST", body: { files: {} } })).status).toBe(401);
  });

  it("is limited per business each hour", async () => {
    await withLeadKey();
    world.db.rpc.rate_limit_hit = (args) => !String(args.p_key).startsWith("lead-inbound:");
    expect((await send(FACEBOOK)).status).toBe(429);
    expect(asked).toEqual([]);
  });
});

describe("the lead key", () => {
  it("an owner or admin makes one, sees it once, and only its hash is kept", async () => {
    for (const role of ["owner", "admin"]) {
      seed(role);
      const res = await call("/api/leads/key", "Bearer token", { method: "POST" });
      expect(res.status).toBe(201);
      const { key } = await res.json();
      expect(key).toMatch(/^oel_[A-Za-z0-9_-]{40,}$/);
      const row = world.db.tables.lead_keys![0]!;
      expect(row.key_hash).toBe(await sha256Hex(key));
      expect(JSON.stringify(world.db.tables.lead_keys)).not.toContain(key);
      expect(await (await call("/api/leads/key", "Bearer token")).json()).toEqual({ key: { hint: key.slice(-4), created_at: row.created_at, last_used_at: null } });
      // It works for the lead route.
      expect((await send(FACEBOOK, key)).status).toBe(201);
    }
  });

  it("turned off, it stops working", async () => {
    await withLeadKey();
    expect((await call("/api/leads/key", "Bearer token", { method: "DELETE" })).status).toBe(200);
    expect(world.db.tables.lead_keys).toEqual([]);
    expect((await send(FACEBOOK)).status).toBe(401);
  });

  it("isn't the office's or the crew's", async () => {
    for (const role of ["office", "field_crew"]) {
      seed(role);
      expect((await call("/api/leads/key", "Bearer token", { method: "POST" })).status, role).toBe(403);
      expect(world.db.tables.lead_keys).toEqual([]);
    }
  });
});

describe("automations and Customer Factor's jobs", () => {
  it("skip a job brought in from CF, or its visit, whatever started the rule", () => {
    expect(cfImportSkip({ imported: true, subject: "visit" })).toMatch(/Customer Factor/);
    expect(cfImportSkip({ imported: true, subject: "job" })).toMatch(/Customer Factor/);
    expect(cfImportSkip({ imported: undefined, subject: "visit" })).toBeNull();
    expect(cfImportSkip({ imported: true, subject: "client" })).toBeNull();
  });

  it("know a deleted visit was on a CF job, so its \"cancelled\" message is skipped too", async () => {
    world.db.tables.jobs = [
      { id: "job-cf", company_id: CO, kind: "one_off", source_id: "cf:upjob:C944:2026-12-08" },
      { id: "job-app", company_id: CO, kind: "one_off", source_id: null },
    ];
    world.db.tables.companies!.find((c) => c.id === CO)!.name = "Sample Wash Co";
    world.db.tables.visits = [];
    world.db.tables.properties = [];
    const gone = (jobId: string) => ({ title: "House washing", kind: "job", client_id: null, job_id: jobId, property_id: null });
    const admin = adminClient(env);
    const cf = await loadContext(admin, CO, "visit", "visit-gone", gone("job-cf"));
    expect(cf?.imported).toBe(true);
    expect(cfImportSkip(cf!)).toMatch(/Customer Factor/);
    const own = await loadContext(admin, CO, "visit", "visit-gone", gone("job-app"));
    expect(own?.imported).toBeUndefined();
  });
});

describe("an AI phone booking's address", () => {
  const BOOKING = {
    full_name: "ava testwash", phone: "+14045550185", street: "1243 Fisker Trace", state: "GA", brand: "washing",
    source: "AI receptionist", services: "House washing", external_id: "ai-booking-1",
  };
  const MILTON = { lat: 34.13, lng: -84.3, formatted: "1243 FISKER TRCE, MILTON, GA, 30004", country: "US", source: "census", street: "FISKER TRCE" };
  const property = () => world.db.tables.properties![0]!;
  const details = () => String(world.db.tables.requests![0]!.details);

  it("found on the map: the spot is saved, the missing town and zip filled in, and the reply says so", async () => {
    await withLeadKey();
    world.lookUp = async () => MILTON;
    const res = await send(BOOKING);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      request_id: "request-1", client_id: "client-1", duplicate: false, reference: 1001,
      address_check: "found", address_on_file: "1243 Fisker Trace, Milton, GA 30004", address_on_map: null, client_name: "Ava Testwash",
    });
    expect(world.looked).toEqual(["1243 Fisker Trace, GA"]);
    expect(property()).toMatchObject({ lat: 34.13, lng: -84.3, located_by: "census", line1: "1243 Fisker Trace", city: "Milton", region: "GA", postal_code: "30004" });
    expect(details()).not.toContain("not found on the map");
  });

  it("the whole address in the street field is split before it's saved and looked up", async () => {
    await withLeadKey();
    world.lookUp = async () => MILTON;
    const res = await send({ ...BOOKING, street: "1243 Fisker Trace, Milton, GA 30004", state: undefined });
    expect(asked[0]!.p_address).toEqual({ line1: "1243 Fisker Trace", city: "Milton", region: "GA", postal_code: "30004" });
    expect(world.looked).toEqual(["1243 Fisker Trace, Milton, GA, 30004"]);
    expect(await res.json()).toMatchObject({ address_check: "found", address_on_file: "1243 Fisker Trace, Milton, GA 30004" });
  });

  it("not found: the request's details say to check the street with the customer", async () => {
    await withLeadKey();
    world.lookUp = async () => "none";
    const res = await send({ ...BOOKING, street: "1243 Fiskar Trace, Milton, GA 30004", state: undefined });
    expect(await res.json()).toMatchObject({ address_check: "not_found", address_on_file: "1243 Fiskar Trace, Milton, GA 30004", client_name: "Ava Testwash" });
    expect(details()).toMatch(/\nAddress not found on the map: check the street spelling with the customer\.$/);
    expect(property()).toMatchObject({ lat: null, lng: null });
    // Zapier sending the same booking again: no new lookup, no second note.
    const again = await send({ ...BOOKING, street: "1243 Fiskar Trace, Milton, GA 30004", state: undefined });
    expect(await again.json()).toMatchObject({ duplicate: true, address_check: "not_found", address_on_file: "1243 Fiskar Trace, Milton, GA 30004" });
    expect(world.looked).toHaveLength(1);
  });

  it("the map spelling the street another way: the spot is saved, and the reply and the request say how the map spells it", async () => {
    await withLeadKey();
    world.lookUp = async () => ({ lat: 34.17, lng: -84.31, formatted: "15745 BURDETTE CT, MILTON, GA, 30004", country: "US", source: "census", street: "BURDETTE CT" });
    const res = await send({ ...BOOKING, street: "15745 Burdett Court, Milton" });
    expect(await res.json()).toMatchObject({ address_check: "different", address_on_map: "15745 Burdette Ct", address_on_file: "15745 Burdett Court, Milton, GA 30004" });
    expect(details()).toMatch(/\nThe map spells this street "15745 Burdette Ct": check the spelling with the customer\.$/);
    // Saved where the map put it; the street as the caller said it isn't changed.
    expect(property()).toMatchObject({ lat: 34.17, lng: -84.31, line1: "15745 Burdett Court, Milton" });
    // Zapier sending the same booking again: the same answer, with no new lookup and no second note.
    const again = await send({ ...BOOKING, street: "15745 Burdett Court, Milton" });
    expect(await again.json()).toMatchObject({ duplicate: true, address_check: "different", address_on_map: "15745 Burdette Ct" });
    expect(world.looked).toHaveLength(1);
    expect(details().match(/The map spells/g)).toHaveLength(1);
  });

  it("a street-wide match (OpenStreetMap's, no house): compared the same way, but no spot is kept", async () => {
    await withLeadKey();
    world.lookUp = async () => ({ lat: 34.17, lng: -84.31, formatted: "Burdette Court", country: "US", source: "openstreetmap", street: "Burdette Court", streetOnly: true });
    expect(await (await send({ ...BOOKING, street: "15745 Burdett Court, Milton" })).json()).toMatchObject({ address_check: "different", address_on_map: "15745 Burdette Court" });
    expect(property()).toMatchObject({ lat: null, lng: null });
    expect(world.asked).toEqual([{ query: "15745 Burdett Court, Milton, GA", number: "15745", state: "GA" }]);
    // Zapier sending the same booking again: still "different", from the note.
    expect(await (await send({ ...BOOKING, street: "15745 Burdett Court, Milton" })).json()).toMatchObject({ duplicate: true, address_check: "different", address_on_map: "15745 Burdette Court" });
    seed();
    await withLeadKey();
    world.lookUp = async () => ({ lat: 34.17, lng: -84.31, formatted: "Burdette Court", country: "US", source: "openstreetmap", street: "Burdette Court", streetOnly: true });
    expect(await (await send({ ...BOOKING, street: "15745 Burdette Ct, Milton" })).json()).toMatchObject({ address_check: "found", address_on_map: null });
    expect(details()).not.toContain("The map spells");
    expect(property()).toMatchObject({ lat: null });
  });

  it("the map's nearest street being another street altogether: not found, and nothing is kept", async () => {
    await withLeadKey();
    world.lookUp = async () => ({ lat: 34.1, lng: -84.3, formatted: "100 Edinburgh Court, Milton, GA, 30004", country: "US", source: "openstreetmap", street: "Edinburgh Court" });
    expect(await (await send({ ...BOOKING, street: "100 Zzyzzogle Court, Milton, GA 30004", state: undefined })).json()).toMatchObject({ address_check: "not_found", address_on_map: null });
    expect(details()).toContain("Address not found on the map");
    expect(details()).not.toContain("The map spells");
    expect(property()).toMatchObject({ lat: null, lng: null });
  });

  it("a street named after its town still gets the town filled in", async () => {
    await withLeadKey();
    world.lookUp = async () => ({ ...MILTON, formatted: "12 ROSWELL RD, ROSWELL, GA, 30075", street: "ROSWELL RD" });
    const res = await send({ ...BOOKING, street: "12 Roswell Rd" });
    expect(await res.json()).toMatchObject({ address_check: "found", address_on_file: "12 Roswell Rd, Roswell, GA 30075" });
  });

  it("the map not answering in time: the reply doesn't wait, and the lookup finishes in the background", async () => {
    await withLeadKey();
    let answer: (found: unknown) => void = () => {};
    world.lookUp = () => new Promise((done) => (answer = done));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let replied = false;
      const pending = Promise.resolve(send({ ...BOOKING, street: "1243 Fiskar Trace, Milton, GA 30004", state: undefined })).finally(() => (replied = true));
      // A second at a time (the key check and the database run in real time between), until it replies.
      for (let second = 0; !replied && second < 60; second++) {
        await new Promise((done) => setImmediate(done));
        await vi.advanceTimersByTimeAsync(1000);
      }
      const res = await pending;
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ address_check: "unknown", address_on_file: "1243 Fiskar Trace, Milton, GA 30004" });
      expect(details()).not.toContain("not found on the map");
    } finally {
      vi.useRealTimers();
    }
    answer("none");
    await vi.waitFor(() => expect(details()).toContain("Address not found on the map"));
  });

  it("not found with only a street (no town or zip): unknown, and nothing is noted", async () => {
    await withLeadKey();
    world.lookUp = async () => "none";
    expect(await (await send(BOOKING)).json()).toMatchObject({ address_check: "unknown", address_on_file: "1243 Fisker Trace, GA" });
    expect(details()).not.toContain("not found on the map");
  });

  it("a whole address in the street line with no commas isn't filled in a second time", async () => {
    await withLeadKey();
    world.lookUp = async () => MILTON;
    const res = await send({ ...BOOKING, street: "1243 Fisker Trace Milton GA 30004", state: undefined });
    expect(await res.json()).toMatchObject({ address_check: "found", address_on_file: "1243 Fisker Trace Milton GA 30004" });
    expect(property()).toMatchObject({ lat: 34.13, city: null, region: null, postal_code: null });
    // Ending with the town and state, no zip: the same.
    seed();
    await withLeadKey();
    world.lookUp = async () => MILTON;
    const town = await send({ ...BOOKING, street: "1243 Fisker Trace Milton GA", state: undefined });
    expect(await town.json()).toMatchObject({ address_check: "found", address_on_file: "1243 Fisker Trace Milton GA" });
  });

  it("the map not reachable: unknown, and nothing is noted", async () => {
    await withLeadKey();
    world.lookUp = async () => "failed";
    expect(await (await send(BOOKING)).json()).toMatchObject({ address_check: "unknown", address_on_file: "1243 Fisker Trace, GA" });
    expect(details()).not.toContain("not found on the map");
  });

  it("a returning client's property with no spot is looked up, and its stored address isn't changed", async () => {
    await withLeadKey();
    world.db.tables.properties!.push({ id: "property-old", company_id: CO, client_id: "client-1", line1: "1243 Fisker Trace", line2: null, city: "Alpharetta", region: null, postal_code: null, country: null, lat: null, lng: null, located_by: null });
    world.lookUp = async () => MILTON;
    const res = await send(BOOKING);
    expect(asked[0]!.p_address).toEqual({ line1: "1243 Fisker Trace", region: "GA" });
    expect(world.looked).toEqual(["1243 Fisker Trace, Alpharetta"]);
    expect(await res.json()).toMatchObject({ address_check: "found", address_on_file: "1243 Fisker Trace, Alpharetta, GA 30004" });
    expect(world.db.tables.properties![0]).toMatchObject({ id: "property-old", lat: 34.13, city: "Alpharetta", region: "GA", postal_code: "30004" });
  });

  it("a property already on the map isn't looked up again", async () => {
    await withLeadKey();
    world.db.tables.properties!.push({ id: "property-old", company_id: CO, client_id: "client-1", line1: "1243 Fisker Trace", line2: null, city: "Milton", region: "GA", postal_code: "30004", country: null, lat: 34.13, lng: -84.3, located_by: "census" });
    expect(await (await send(BOOKING)).json()).toMatchObject({ address_check: "found", address_on_file: "1243 Fisker Trace, Milton, GA 30004" });
    expect(world.looked).toEqual([]);
  });

  it("no address at all: unknown, with nothing on file", async () => {
    await withLeadKey();
    expect(await (await send({ ...BOOKING, street: undefined, state: undefined })).json()).toMatchObject({ address_check: "unknown", address_on_file: null, client_name: "Ava Testwash" });
    expect(world.looked).toEqual([]);
  });

  it("other leads aren't checked while they wait, and their reply is as before", async () => {
    await withLeadKey();
    const res = await send({ ...FACEBOOK, street_address: "1243 Fisker Trace, Milton, GA 30004", city: undefined, zip_code: undefined });
    expect(await res.json()).toEqual({ request_id: "request-1", client_id: "client-1", duplicate: false, reference: 1001 });
    expect(world.looked).toEqual([]);
    // An AI call summary (not a booking) is the same.
    const call = await send({ ...BOOKING, external_id: "ai-call-9" });
    expect(Object.keys(await call.json()).sort()).toEqual(["client_id", "duplicate", "reference", "request_id"]);
    expect(world.looked).toEqual([]);
  });
});

/**
 * Bringing in the nightly Customer Factor + GoHighLevel files (routes/cfGhlImport.ts): who may (an
 * owner or admin signed in, or the office Mac with the business's import key, which opens nothing
 * else), what a dry run says (and that it writes nothing), how the plan reaches the database, and
 * the owner's key: made, shown once, kept only as a hash, turned off. The database is in memory
 * (fixtures/memoryDb.ts) and import_cf_ghl is acted out; supabase/tests/cf_ghl_import_test.sql covers
 * the function itself. Every person and number here is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/lib/recovery";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, who: { sub: "viewer" } as Record<string, unknown> }));
vi.mock("../src/lib/supabase", async () => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { adminClient: () => memoryClient(() => world.db), userClient: () => memoryClient(() => world.db, () => world.who), publishableKey: () => "key" };
});
const { app } = await import("../src/app");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;
const CO = "00000000-0000-4000-8000-0000000000f1";
const OTHER = "00000000-0000-4000-8000-0000000000f2";
const KEY = "oei_testkeytestkeytestkeytestkeytestkeytest1";

const CUSTOMERS = "Id,Customer Name,Company Name,Salutation,First Name,Last Name,Street Address,Address 2,City,State,Zip Code,Home Phone,Work Phone,Cell Phone,Fax,Alt. Phone,Alt. Contact,Email,Notes,Marketing Method,Date Added,Star Rating,Customer Type,Referral,Send Preference: Email,Send Preference: Text";
const FILES = {
  "cf-customers.csv": `${CUSTOMERS}\r\n424,Ada Example,,,Ada,Example,10 Test Way,,Milton,GA,30004,,,404-555-0101,,,,ada@example.com,,Google,03/14/23,n/a,,,X,X\r\n`,
  "cf-prospects.csv": "Id,Prospect Name,Company Name,Salutation,First Name,Last Name,Street Address,Address 2,City,State,Zip Code,Home Phone,Work Phone,Cell Phone,Fax,Email,Marketing Method,Date Prospect Added,Estimate Information,Status\r\n"
    + "424,Dee Prospect,,,Dee,,20 Sample Rd,,Alpharetta,GA,30005,,,404-555-0105,,,,09/22/26,09/22/26 House Washing 700.00,Pending Sent Only\r\n",
  // No history and no GHL contacts tonight, but the files came.
  "cf-customers-jobs-estimates.csv": "Id,Customer Name,Address,Job Date,Job Type,Job Details,Price,Invoice Number,Estimate Information,Status\r\n",
  "ghl-contacts.json": "[]",
  "SUMMARY.txt": "Business backup",
};
const FILE_NAMES = ["cf-customers.csv", "cf-prospects.csv", "cf-customers-jobs-estimates.csv", "ghl-contacts.json"];

/** What import_cf_ghl was asked, acted out: each row comes back new, with an id. */
const imported: Array<{ kind: string; rows: Row[] }> = [];
function seed(role = "owner") {
  imported.length = 0;
  world.who = { sub: "viewer" };
  world.db = memoryDb({
    memberships: [{ company_id: CO, user_id: "viewer", active: true, role, role_id: null, subcontractor_id: null }],
    companies: [{ id: CO, timezone: "America/New_York", settings: {} }, { id: OTHER, timezone: "America/New_York", settings: {} }],
    clients: [{ id: "app-1", company_id: CO, phone: "+14045550150", email: null, custom_fields: {} }],
    services: [{ company_id: CO, name: "House Washing" }],
    import_keys: [],
    quotes: [], jobs: [], requests: [],
  });
  world.db.rpc.import_cf_ghl = (args) => {
    imported.push({ kind: args.p_kind as string, rows: args.p_rows as Row[] });
    if (args.p_kind === "close_requests" || args.p_kind === "close_deals") return { closed: 0 };
    if (args.p_kind === "close_upcoming") return { closed: 1 };
    return (args.p_rows as Row[]).map((r, i) => ({ source_id: r.source_id, id: `${args.p_kind}-${i}`, new: true, changed: true }));
  };
}
beforeEach(() => seed());
afterEach(() => vi.unstubAllGlobals());

const post = (body: unknown, auth = "Bearer token", path = "/api/import/cf-ghl") =>
  app.request(path, { method: "POST", headers: { Authorization: auth, "X-Company-Id": CO, "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);

async function withKey(companyId = CO) {
  world.db.tables.import_keys!.push({ id: "key-1", company_id: companyId, key_hash: await sha256Hex(KEY), hint: KEY.slice(-4), last_used_at: null });
}

describe("who may bring the files in", () => {
  it("an owner or admin signed in", async () => {
    for (const role of ["owner", "admin"]) {
      seed(role);
      expect((await post({ files: FILES, dry_run: true })).status).toBe(200);
    }
  });

  it("not the rest of the team", async () => {
    seed("office");
    const res = await post({ files: FILES, dry_run: true });
    expect(res.status).toBe(403);
    expect(imported).toEqual([]);
  });

  it("the office Mac with the business's import key, for that business, and it notes when", async () => {
    await withKey();
    const res = await post({ files: FILES }, `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    expect(imported.find((i) => i.kind === "clients")?.rows.map((r) => r.source_id)).toEqual(["cf:C424", "cf:P424"]);
    expect(world.db.tables.import_keys![0]!.last_used_at).toBeTruthy();
  });

  it("brings the key's own business in, whatever business the request names", async () => {
    await withKey(OTHER);
    world.db.tables.clients!.push({ id: "other-1", company_id: OTHER, phone: "+14045550101", email: null, custom_fields: {} });
    const res = await post({ files: FILES, dry_run: true }, `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    // Ada matched the other business's client by phone, so it planned for that business.
    expect((await res.json()).clients).toMatchObject({ new: 1, linked: 1 });
  });

  it("not with a wrong or turned-off key", async () => {
    const res = await post({ files: FILES }, `Bearer ${KEY}`);
    expect(res.status).toBe(401);
    expect(imported).toEqual([]);
  });

  it("the key opens nothing else", async () => {
    await withKey();
    for (const [method, path] of [["GET", "/api/settings/sending"], ["GET", "/api/calendar-feed"], ["GET", "/api/import/cf-ghl/key"], ["POST", "/api/import/cf-ghl/key"], ["DELETE", "/api/import/cf-ghl/key"]]) {
      world.who = {};
      const res = await app.request(path!, { method, headers: { Authorization: `Bearer ${KEY}`, "X-Company-Id": CO } }, env);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(world.db.tables.import_keys).toHaveLength(1);
  });
});

describe("a dry run", () => {
  it("says what would come in and writes nothing", async () => {
    await withKey();
    const before = JSON.stringify(world.db.tables);
    const res = await post({ files: FILES, dry_run: true }, `Bearer ${KEY}`);
    const body = await res.json();
    expect(body).toMatchObject({ dry_run: true, files: FILE_NAMES, missing: [], ignored: ["SUMMARY.txt"], clients: { new: 2, updated: 0, linked: 0 }, quotes: { new: 1, updated: 0 } });
    expect(imported).toEqual([]);
    expect(JSON.stringify(world.db.tables)).toBe(before);
    expect(world.db.rpcs.map((r) => r.fn)).not.toContain("import_cf_ghl");
  });

  it("also from the address, and from a form with a field per file", async () => {
    const form = new FormData();
    form.append("files", new File([FILES["cf-customers.csv"]], "2026-11-29/cf-customers.csv"));
    const res = await app.request("/api/import/cf-ghl?dry_run=true", { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": CO }, body: form }, env);
    expect(await res.json()).toMatchObject({ dry_run: true, files: ["cf-customers.csv"], clients: { new: 1 } });
    expect(imported).toEqual([]);
  });

  it("looks at a part of a night's files, and says which are missing", async () => {
    const res = await post({ files: { "cf-customers.csv": FILES["cf-customers.csv"] }, dry_run: true });
    expect(res.status).toBe(200);
    expect((await res.json()).missing).toEqual(["cf-customers-jobs-estimates.csv", "cf-prospects.csv", "ghl-contacts.json"]);
  });

  it("says so when none of the files is a backup file", async () => {
    const res = await post({ files: { "notes.txt": "hi" }, dry_run: true });
    expect(res.status).toBe(400);
  });
});

describe("an import", () => {
  it("brings clients in first, then their quotes with the clients' ids", async () => {
    const res = await post({ files: FILES });
    const body = await res.json();
    expect(body).toMatchObject({ dry_run: false, clients: { new: 2, failed: 0 }, quotes: { new: 1 } });
    const quotes = imported.find((i) => i.kind === "quotes")!.rows;
    expect(quotes).toEqual([expect.objectContaining({ source_id: "cf:est:P424:2026-09-22", client_id: "clients-1", status: "sent" })]);
    expect(quotes[0]).not.toHaveProperty("client_source_id");
    // No GHL deals came, so no lead is closed for want of one.
    expect(imported.some((i) => i.kind === "close_requests")).toBe(false);
    expect(imported.some((i) => i.kind === "close_deals")).toBe(false);
  });

  it("puts CF's upcoming jobs on the schedule after the done ones, follows one CF moved, and calls off the rest", async () => {
    const HISTORY = "Id,Customer Name,Address,Job Date,Job Type,Job Details,Price,Invoice Number,Estimate Information,Status";
    const withJobs = {
      ...FILES,
      "cf-customers-jobs-estimates.csv": `${HISTORY}\r\n424,Ada Example,10 Test Way,06/03/25,House Washing,,450.00,1201\r\n424,Ada Example,10 Test Way,05/22/2099,Roof Cleaning,Soft wash,600.00\r\n`,
    };
    // Here already: Ada's upcoming job on May 1, 2099, which CF has moved to May 22; and an old one called off.
    world.db.tables.jobs!.push({ company_id: CO, source_id: "cf:upjob:C424:2099-05-01", status: "active" }, { company_id: CO, source_id: "cf:upjob:C424:2099-01-01", status: "archived" });
    const dry = await (await post({ files: withJobs, dry_run: true })).json();
    expect(dry.upcoming_jobs).toEqual({ new: 0, updated: 0, moved: 1 });
    expect(dry.left_out).not.toHaveProperty("upcoming_job_rows");
    expect(imported).toEqual([]);
    const body = await (await post({ files: withJobs })).json();
    expect(body.upcoming_jobs).toMatchObject({ new: 1, closed: 1, moved: 1 });
    const kinds = imported.map((i) => i.kind);
    expect(kinds.indexOf("jobs")).toBeLessThan(kinds.indexOf("upcoming_jobs"));
    expect(kinds.indexOf("upcoming_jobs")).toBeLessThan(kinds.indexOf("close_upcoming"));
    expect(imported.find((i) => i.kind === "upcoming_jobs")!.rows).toEqual([{
      source_id: "cf:upjob:C424:2099-05-22", client_id: "clients-0", title: "Roof Cleaning", brand: "washing", scheduled_on: "2099-05-22", moved_from: "cf:upjob:C424:2099-05-01",
      lines: [{ name: "Roof Cleaning", description: "Soft wash", quantity: 1, unit_price: 600 }],
    }]);
    expect(imported.find((i) => i.kind === "close_upcoming")!.rows).toEqual(["cf:upjob:C424:2099-05-22"]);
  });

  it("counts GoHighLevel's deals apart from Customer Factor's estimates, dated in the business's time zone", async () => {
    const contacts = JSON.stringify([{ id: "ghlDee", contactName: "Dee P", phone: "+14045550105" }]);
    const deals = JSON.stringify([
      // 1 am UTC on June 2 is June 1 in Georgia: since tracking.
      { id: "won1", contactId: "ghlDee", pipelineId: "Z0btjmoPFIpKK50u0LdK", status: "won", monetaryValue: 1234.5, createdAt: "2026-06-02T01:00:00.000Z" },
      { id: "lost1", contactId: "ghlDee", pipelineId: "76ekPkjF8XzWkXiaWRZQ", status: "lost", monetaryValue: 99, createdAt: "2026-07-02T15:00:00.000Z" },
    ]);
    const withDeals = { ...FILES, "ghl-contacts.json": contacts, "ghl-opportunities.json": deals };
    const dry = await (await post({ files: withDeals, dry_run: true })).json();
    expect(dry).toMatchObject({ quotes: { new: 1, updated: 0 }, deals: { new: 2, updated: 0 }, won_since_tracking: { washing: { deals: 1, value: 1234.5 }, lights: { deals: 0, value: 0 } } });
    expect(imported).toEqual([]);
    const body = await (await post({ files: withDeals })).json();
    expect(body).toMatchObject({ quotes: { new: 1 }, deals: { new: 2 } });
    const calls = imported.filter((i) => i.kind === "quotes");
    expect(calls.map((c) => c.rows.map((r) => r.source_id))).toEqual([["cf:est:P424:2026-09-22"], ["ghl:deal:won1", "ghl:deal:lost1"]]);
    expect(calls[1]!.rows[0]).toMatchObject({ status: "approved", created_on: "2026-06-01", cf_status: null, lines: [{ name: "GoHighLevel deal", quantity: 1, unit_price: 1234.5 }] });
  });

  it("reports a row the database couldn't bring in, and carries on", async () => {
    world.db.rpc.import_cf_ghl = (args) => {
      imported.push({ kind: args.p_kind as string, rows: args.p_rows as Row[] });
      return (args.p_rows as Row[]).map((r, i) => (i === 0 ? { source_id: r.source_id, error: "something" } : { source_id: r.source_id, id: "x", new: false, changed: false }));
    };
    const body = await (await post({ files: FILES })).json();
    expect(body.clients).toMatchObject({ failed: 1, unchanged: 1 });
    expect(body.problems).toContain("cf:C424: something");
    // Ada's client didn't come in, so neither do quotes for her; Dee's did.
    expect(imported.find((i) => i.kind === "quotes")!.rows).toHaveLength(1);
  });

  it("brings nothing in from a night when one of the backups failed", async () => {
    await withKey();
    for (const gone of FILE_NAMES) {
      const files: Record<string, string> = { ...FILES };
      delete files[gone];
      const res = await post({ files }, `Bearer ${KEY}`);
      expect(res.status, gone).toBe(422);
      expect((await res.json()).error).toContain(gone);
    }
    // Came, but empty (a signed-out CF saves a blank file) is missing too.
    expect((await post({ files: { ...FILES, "cf-prospects.csv": "  \r\n" } }, `Bearer ${KEY}`)).status).toBe(422);
    expect(imported).toEqual([]);
  });

  it("closes no lead when GHL's deals came without its contacts", async () => {
    const deals = JSON.stringify([{ id: "opp1", contactId: "ghl1", pipelineId: "Z0btjmoPFIpKK50u0LdK", pipelineStageId: "83ffaae9-d5c3-4177-8e14-ea6d68530610", status: "open" }]);
    const res = await post({ files: { ...FILES, "ghl-opportunities.json": deals } });
    expect(res.status).toBe(200);
    // With no contacts, no deal has a person: every open lead would look closed.
    expect(imported.some((i) => i.kind === "close_requests")).toBe(false);
    expect(imported.some((i) => i.kind === "close_deals")).toBe(false);
  });

  it("names every deal brought in as a quote in one call, so the quotes of deals GHL no longer has are archived", async () => {
    const contacts = [{ id: "ghl1", firstName: "Dee", lastName: "Example", phone: "+14045550171" }];
    const deals = [
      { id: "won1", contactId: "ghl1", pipelineId: "Z0btjmoPFIpKK50u0LdK", pipelineStageId: "x", status: "won", monetaryValue: 400, createdAt: "2026-07-01T15:00:00.000Z" },
      { id: "lost1", contactId: "ghl1", pipelineId: "76ekPkjF8XzWkXiaWRZQ", pipelineStageId: "x", status: "lost", monetaryValue: 900, createdAt: "2026-08-01T15:00:00.000Z" },
    ];
    const res = await post({ files: { ...FILES, "ghl-contacts.json": JSON.stringify(contacts), "ghl-opportunities.json": JSON.stringify(deals) } });
    expect(res.status).toBe(200);
    const close = imported.filter((i) => i.kind === "close_deals");
    expect(close).toHaveLength(1);
    expect([...close[0]!.rows].sort()).toEqual(["ghl:deal:lost1", "ghl:deal:won1"]);
    // After the deals themselves.
    expect(imported.findIndex((i) => i.kind === "close_deals")).toBeGreaterThan(imported.findIndex((i) => i.kind === "quotes" && i.rows.some((r) => String(r.source_id).startsWith("ghl:deal:"))));
    expect((await res.json()).deals.closed).toBe(0);
  });

  it("names every lead still open in one call, however many", async () => {
    const contacts = Array.from({ length: 450 }, (_, i) => ({ id: `ghl${i}`, firstName: "Lead", lastName: `Number ${i}` }));
    const deals = contacts.map((c, i) => ({ id: `opp${i}`, contactId: c.id, pipelineId: "Z0btjmoPFIpKK50u0LdK", pipelineStageId: "83ffaae9-d5c3-4177-8e14-ea6d68530610", status: "open" }));
    const res = await post({ files: { ...FILES, "ghl-contacts.json": JSON.stringify(contacts), "ghl-opportunities.json": JSON.stringify(deals) } });
    expect(res.status).toBe(200);
    const close = imported.filter((i) => i.kind === "close_requests");
    expect(close).toHaveLength(1);
    expect(close[0]!.rows).toHaveLength(450);
    // The leads themselves came in batches.
    expect(imported.filter((i) => i.kind === "requests").map((i) => i.rows.length)).toEqual([400, 50]);
  });
});

describe("the nightly import key", () => {
  it("the owner makes one, sees it once, and only its hash is kept", async () => {
    const res = await app.request("/api/import/cf-ghl/key", { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": CO } }, env);
    expect(res.status).toBe(201);
    const { key, hint } = await res.json();
    expect(key).toMatch(/^oei_[A-Za-z0-9_-]{40,}$/);
    const kept = world.db.tables.import_keys![0]!;
    expect(kept.key_hash).toBe(await sha256Hex(key));
    expect(JSON.stringify(world.db.tables)).not.toContain(key);
    expect(hint).toBe(key.slice(-4));
    const shown = await (await app.request("/api/import/cf-ghl/key", { headers: { Authorization: "Bearer token", "X-Company-Id": CO } }, env)).json();
    expect(shown.key).toEqual({ hint, created_at: kept.created_at, last_used_at: null });
    expect(JSON.stringify(shown)).not.toContain(key);
  });

  it("turned off, it stops working", async () => {
    await withKey();
    await app.request("/api/import/cf-ghl/key", { method: "DELETE", headers: { Authorization: "Bearer token", "X-Company-Id": CO } }, env);
    expect(world.db.tables.import_keys).toEqual([]);
    expect((await post({ files: FILES }, `Bearer ${KEY}`)).status).toBe(401);
  });

  it("is the owner's: an admin can import but not make one", async () => {
    seed("admin");
    const res = await app.request("/api/import/cf-ghl/key", { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": CO } }, env);
    expect(res.status).toBe(403);
    expect(world.db.tables.import_keys).toEqual([]);
  });
});

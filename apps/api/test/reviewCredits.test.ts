/**
 * Review bonuses on the server: the payroll read the office Mac makes with the nightly backup key
 * (GET /api/off-site/review-credits, routes/backupKey.ts) and the usual guess at who earned a new
 * Google review (services/reviewCredits.ts creditNewReviews). The read: only with the backup key,
 * for the key's own business, by the review's day in the company's time zone, both kinds of review,
 * the customer's first name only, rate-limited, and the dates checked. The guess: the customer by
 * the Google app's match or the one customer of that name, the latest job's crew within 60 days,
 * nobody otherwise, and each review once. The database is in memory (fixtures/memoryDb.ts), so the
 * tables' own rules are supabase/tests/review_credits_test.sql's. Every name here is made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/lib/recovery";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, who: { sub: "viewer" } as Record<string, unknown> }));
vi.mock("../src/lib/supabase", async () => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { adminClient: () => memoryClient(() => world.db), userClient: () => memoryClient(() => world.db, () => world.who), publishableKey: () => "key" };
});
const { app } = await import("../src/app");
const { creditNewReviews } = await import("../src/services/reviewCredits");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;
const CO = "00000000-0000-4000-8000-0000000000d1";
const OTHER = "00000000-0000-4000-8000-0000000000d2";
const BACKUP_KEY = "oeb_reviewkeyreviewkeyreviewkeyreviewkey123";
const OTHER_KEY = "oeb_otherkeyotherkeyotherkeyotherkeyother12";
const IMPORT_KEY = "oei_importkeyimportkeyimportkeyimportkey12";

function seed() {
  world.who = { sub: "viewer" };
  world.db = memoryDb({
    memberships: [
      { company_id: CO, user_id: "viewer", active: true, role: "owner", role_id: null, subcontractor_id: null },
      { company_id: CO, user_id: "mike", active: true, role: "field_crew", role_id: null, subcontractor_id: null },
      { company_id: CO, user_id: "ana", active: true, role: "field_crew", role_id: null, subcontractor_id: null },
      { company_id: CO, user_id: "gone", active: false, role: "field_crew", role_id: null, subcontractor_id: null },
      { company_id: CO, user_id: "subby", active: true, role: "subcontractor", role_id: null, subcontractor_id: "s1" },
      { company_id: OTHER, user_id: "otto", active: true, role: "owner", role_id: null, subcontractor_id: null },
    ],
    profiles: [
      { user_id: "viewer", full_name: "Will Owner", email: "will@example.com" },
      { user_id: "mike", full_name: "Mike Lee", email: "mike@example.com" },
      { user_id: "ana", full_name: "Ana Ruiz", email: null },
      { user_id: "otto", full_name: "Otto Other", email: "otto@example.com" },
    ],
    companies: [
      { id: CO, timezone: "America/New_York", settings: { review_bonus: 15 } },
      { id: OTHER, timezone: "America/New_York", settings: {} },
    ],
    clients: [
      { id: "c-ann", company_id: CO, display_name: "Ann Ray", name_key: "ann ray" },
      { id: "c-bo1", company_id: CO, display_name: "Bo Fox", name_key: "bo fox" },
      { id: "c-bo2", company_id: CO, display_name: "Bo  Fox", name_key: "bo fox" },
      { id: "c-cy", company_id: CO, display_name: "Cy Low", name_key: "cy low" },
      { id: "c-olga", company_id: OTHER, display_name: "Olga Other", name_key: "olga other" },
    ],
    logged_reviews: [
      { id: "l1", company_id: CO, reviewed_on: "2026-11-30", rating: 5, reviewer_name: "Ann Ray", client_id: "c-ann", source: "facebook" },
      { id: "l2", company_id: CO, reviewed_on: "2026-12-14", rating: 4, reviewer_name: "Late Larry", client_id: null, source: "google" },
      { id: "l3", company_id: OTHER, reviewed_on: "2026-12-01", rating: 5, reviewer_name: "Olga Other", client_id: "c-olga", source: "google" },
    ],
    reviews: [
      // 11:30pm Sunday Dec 13 in Georgia is Monday in UTC: still in the period.
      { id: "g1", company_id: CO, posted_at: "2026-12-14T04:30:00Z", rating: 5, reviewer_name: "Bo Fox", reviewer_anonymous: false, client_id: null, deleted_at: null },
      { id: "g2", company_id: CO, posted_at: "2026-12-02T15:00:00Z", rating: 3, reviewer_name: "Deleted Dee", reviewer_anonymous: false, client_id: null, deleted_at: "2026-12-03T00:00:00Z" },
      { id: "g3", company_id: CO, posted_at: "2026-12-14T05:30:00Z", rating: 5, reviewer_name: "Too Late", reviewer_anonymous: false, client_id: null, deleted_at: null },
    ],
    review_credits: [
      { id: "rc1", company_id: CO, logged_review_id: "l1", google_review_id: null, user_id: "mike" },
      { id: "rc2", company_id: CO, logged_review_id: "l1", google_review_id: null, user_id: "ana" },
      { id: "rc3", company_id: CO, logged_review_id: null, google_review_id: "g1", user_id: "mike" },
      { id: "rc4", company_id: CO, logged_review_id: null, google_review_id: "g2", user_id: "ana" },
      { id: "rc5", company_id: CO, logged_review_id: "l2", google_review_id: null, user_id: "ana" },
      { id: "rc6", company_id: OTHER, logged_review_id: "l3", google_review_id: null, user_id: "otto" },
    ],
    review_credit_checks: [],
    backup_keys: [], import_keys: [], activity: [], notifications: [],
    jobs: [], visits: [], visit_assignees: [], crew_members: [], time_entries: [],
  });
}
beforeEach(seed);

async function withKeys() {
  world.db.tables.backup_keys!.push(
    { id: "bkey-1", company_id: CO, key_hash: await sha256Hex(BACKUP_KEY), hint: BACKUP_KEY.slice(-4), last_used_at: null },
    { id: "bkey-2", company_id: OTHER, key_hash: await sha256Hex(OTHER_KEY), hint: OTHER_KEY.slice(-4), last_used_at: null },
  );
  world.db.tables.import_keys!.push({ id: "ikey-1", company_id: CO, key_hash: await sha256Hex(IMPORT_KEY), hint: IMPORT_KEY.slice(-4), last_used_at: null });
}
const asKey = (path: string, key = BACKUP_KEY) => {
  world.who = {};
  return app.request(path, { headers: { Authorization: `Bearer ${key}`, "X-Company-Id": CO } }, env);
};
const PERIOD = "/api/off-site/review-credits?from=2026-11-30&to=2026-12-13";

describe("the payroll read, with the backup key", () => {
  it("lists each team member's reviews in the period, both kinds, by the company's day", async () => {
    await withKeys();
    const res = await asKey(PERIOD);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ from: "2026-11-30", to: "2026-12-13", time_zone: "America/New_York", bonus_per_review: 15, reviews: 2, reviews_without_credit: 0 });
    expect(body.members).toEqual([
      { user_id: "mike", display_name: "Mike Lee", first_name: "Mike", email: "mike@example.com", count: 2, reviews: [
        { date: "2026-11-30", stars: 5, customer_first_name: "Ann", source: "facebook" },
        { date: "2026-12-13", stars: 5, customer_first_name: "Bo", source: "google" },
      ] },
      { user_id: "ana", display_name: "Ana Ruiz", first_name: "Ana", email: null, count: 1, reviews: [{ date: "2026-11-30", stars: 5, customer_first_name: "Ann", source: "facebook" }] },
    ]);
    // Only first names of customers, never their whole name.
    expect(JSON.stringify(body)).not.toContain("Ray");
    expect(world.db.tables.backup_keys!.find((k: Row) => k.id === "bkey-1")!.last_used_at).toBeTruthy();
  });

  it("is the key's own business's, whatever business the request names", async () => {
    await withKeys();
    const body = await (await asKey(PERIOD, OTHER_KEY)).json();
    expect(body.members.map((m: Row) => m.user_id)).toEqual(["otto"]);
    expect(body.bonus_per_review).toBe(10);
  });

  it("checks the dates", async () => {
    await withKeys();
    for (const q of ["", "?from=2026-11-30", "?from=2026-13-01&to=2026-12-13", "?from=yesterday&to=today", "?from=2026-12-13&to=2026-11-30", "?from=2026-01-01&to=2026-12-31"]) {
      expect((await asKey(`/api/off-site/review-credits${q}`)).status, q).toBe(400);
    }
  });

  it("is rate-limited like the other reads", async () => {
    await withKeys();
    // The review reads' own limit (60 an hour) is used up; the wrong-key limit isn't touched.
    world.db.rpc.rate_limit_hit = (args) => args.p_max !== 60;
    expect((await asKey(PERIOD)).status).toBe(429);
  });

  it("can't be read with an import key, a sign-in or a wrong key", async () => {
    await withKeys();
    expect((await asKey(PERIOD, IMPORT_KEY)).status).toBe(401);
    expect((await asKey(PERIOD, "oeb_wrongwrongwrongwrongwrongwrongwrongwrong1")).status).toBe(401);
    world.who = { sub: "viewer" };
    expect((await app.request(PERIOD, { headers: { Authorization: "Bearer token", "X-Company-Id": CO } }, env)).status).toBe(401);
  });
});

describe("the usual guess at who earned a new Google review", () => {
  const NOW = new Date("2026-12-05T17:00:00Z");
  function withWork() {
    const t = world.db.tables;
    t.reviews = [
      { id: "r-ann", company_id: CO, posted_at: "2026-12-04T20:00:00Z", reviewer_name: "ANN  RAY", reviewer_anonymous: false, client_id: null, deleted_at: null },
      { id: "r-fox", company_id: CO, posted_at: "2026-12-04T20:00:00Z", reviewer_name: "Bo Fox", reviewer_anonymous: false, client_id: null, deleted_at: null },
      { id: "r-cy", company_id: CO, posted_at: "2026-12-04T20:00:00Z", reviewer_name: "C. L.", reviewer_anonymous: false, client_id: "c-cy", deleted_at: null },
      { id: "r-old", company_id: CO, posted_at: "2026-09-01T20:00:00Z", reviewer_name: "Ann Ray", reviewer_anonymous: false, client_id: null, deleted_at: null },
    ];
    t.review_credits = [];
    t.jobs = [{ id: "j-ann", company_id: CO, client_id: "c-ann" }, { id: "j-ann-old", company_id: CO, client_id: "c-ann" }, { id: "j-cy", company_id: CO, client_id: "c-cy" }];
    t.visits = [
      { id: "v1", company_id: CO, job_id: "j-ann", scheduled_on: "2026-12-03", completed_at: "2026-12-03T20:00:00Z", status: "completed", kind: "job", crew_id: "blue" },
      { id: "v0", company_id: CO, job_id: "j-ann-old", scheduled_on: "2026-11-10", completed_at: "2026-11-10T20:00:00Z", status: "completed", kind: "job", crew_id: null },
      // Cy's last job was long before the review: nobody.
      { id: "v9", company_id: CO, job_id: "j-cy", scheduled_on: "2026-08-01", completed_at: "2026-08-01T20:00:00Z", status: "completed", kind: "job", crew_id: null },
    ];
    t.visit_assignees = [{ company_id: CO, visit_id: "v0", user_id: "viewer" }, { company_id: CO, visit_id: "v9", user_id: "ana" }];
    t.crew_members = [{ company_id: CO, crew_id: "blue", user_id: "mike" }, { company_id: CO, crew_id: "blue", user_id: "gone" }];
    t.time_entries = [{ company_id: CO, visit_id: "v1", user_id: "ana" }];
  }

  it("credits everyone on the customer's latest job, and asks about the rest", async () => {
    withWork();
    expect(await creditNewReviews(memoryClient(() => world.db) as never, CO, NOW)).toEqual({ looked: 3, credited: 1, nobody: 2 });
    const credits = world.db.tables.review_credits!;
    // Ann (by name): her latest job's crew (Mike; not "gone", who left) and Ana, who clocked in to it.
    expect(credits.filter((c: Row) => c.google_review_id === "r-ann").map((c: Row) => c.user_id).sort()).toEqual(["ana", "mike"]);
    expect(credits.every((c: Row) => c.auto === true)).toBe(true);
    // Two customers named Bo Fox: no match. Cy (matched by the Google app): no job in 60 days.
    expect(credits.filter((c: Row) => c.google_review_id !== "r-ann")).toEqual([]);
    const checks = Object.fromEntries(world.db.tables.review_credit_checks!.map((c: Row) => [c.google_review_id, c.state]));
    expect(checks).toEqual({ "r-ann": "auto", "r-fox": "none", "r-cy": "none" });
  });

  it("never credits a subcontractor who worked the job (they aren't in the boxes to untick)", async () => {
    withWork();
    world.db.tables.visit_assignees!.push({ company_id: CO, visit_id: "v1", user_id: "subby" });
    world.db.tables.time_entries!.push({ company_id: CO, visit_id: "v1", user_id: "subby" });
    await creditNewReviews(memoryClient(() => world.db) as never, CO, NOW);
    expect(world.db.tables.review_credits!.filter((c: Row) => c.google_review_id === "r-ann").map((c: Row) => c.user_id).sort()).toEqual(["ana"]);
  });

  it("looks at each review once, and leaves one someone already chose for alone", async () => {
    withWork();
    world.db.tables.review_credits!.push({ id: "x", company_id: CO, logged_review_id: null, google_review_id: "r-fox", user_id: "viewer", auto: false });
    await creditNewReviews(memoryClient(() => world.db) as never, CO, NOW);
    expect(world.db.tables.review_credit_checks!.find((c: Row) => c.google_review_id === "r-fox")!.state).toBe("hand");
    expect(world.db.tables.review_credits!.filter((c: Row) => c.google_review_id === "r-fox").map((c: Row) => c.user_id)).toEqual(["viewer"]);
    // Someone clears Ann's credits: the next sync doesn't put them back.
    world.db.tables.review_credits = world.db.tables.review_credits!.filter((c: Row) => c.google_review_id !== "r-ann");
    expect(await creditNewReviews(memoryClient(() => world.db) as never, CO, NOW)).toEqual({ looked: 0, credited: 0, nobody: 0 });
    expect(world.db.tables.review_credits!.filter((c: Row) => c.google_review_id === "r-ann")).toEqual([]);
  });
});

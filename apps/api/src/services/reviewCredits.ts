/**
 * Review bonuses on the server (the rules are packages/core/src/reviewCredits.ts; the tables are
 * supabase/migrations/202612010007001_review_credits.sql):
 *
 *   creditNewReviews   After the Google reviews sync (googleReviews.ts syncDueReviews), each Google
 *                      review from the last 60 days the server hasn't looked at yet: matched to a
 *                      customer (the match the Google app made, else the one customer with exactly
 *                      the reviewer's name), and credited to everyone who worked that customer's
 *                      latest job. With no customer or no job, nobody: the home page then asks "Who
 *                      earned it?". Each review is looked at once (review_credit_checks), so a
 *                      review someone has changed by hand stays as they left it.
 *
 *   reviewCreditsFor   The payroll read (GET /api/off-site/review-credits, routes/backupKey.ts):
 *                      per team member, the reviews credited to them in a range of days.
 */
import { addDays, localDate, zonedTimeToUtc } from "@crewtavo/core/time";
import { CREDIT_LOOKBACK_DAYS, WORKED, latestJobCrew, matchClientByName, payrollCredits, reviewBonus, reviewDay, type CreditReview, type CrewVisit } from "@crewtavo/core/reviewCredits";
import { nameKey } from "@crewtavo/core/reviews";
import type { Db } from "../lib/supabase";

/** Lists read with .in() a piece at a time, so a long one never makes too long an address. */
const chunks = <T,>(list: readonly T[], size = 200): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []) as T;
}

/**
 * Every row of a read, a thousand at a time: the database sends at most 1,000 rows a request, and a
 * long-standing customer's visits (or their clock entries) can run past that. `read(from, to)` makes
 * the read anew for each page, sorted so no row is skipped or sent twice.
 */
async function allRows<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const page = must(await read(rows.length, rows.length + 999));
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

async function timeZoneOf(admin: Db, companyId: string): Promise<string> {
  const company = must(await admin.from("companies").select("timezone").eq("id", companyId).maybeSingle());
  return (company as { timezone?: string } | null)?.timezone || "America/New_York";
}

/**
 * The usual guess at who earned each of a company's new Google reviews (see the top). Returns how
 * many reviews it looked at, credited, and left for someone to choose.
 */
export async function creditNewReviews(admin: Db, companyId: string, now = new Date()) {
  const tally = { looked: 0, credited: 0, nobody: 0 };
  const tz = await timeZoneOf(admin, companyId);
  const since = new Date(now.getTime() - CREDIT_LOOKBACK_DAYS * 86_400_000).toISOString();
  const reviews = must(
    await admin.from("reviews").select("id, reviewer_name, reviewer_anonymous, client_id, posted_at").eq("company_id", companyId).is("deleted_at", null).gte("posted_at", since),
  );
  if (!reviews.length) return tally;
  const ids = reviews.map((r) => r.id);
  const checked = new Set<string>();
  const credited = new Set<string>();
  for (const part of chunks(ids)) {
    for (const c of must(await admin.from("review_credit_checks").select("google_review_id").eq("company_id", companyId).in("google_review_id", part))) checked.add(c.google_review_id);
    for (const c of must(await admin.from("review_credits").select("google_review_id").eq("company_id", companyId).in("google_review_id", part))) if (c.google_review_id) credited.add(c.google_review_id);
  }
  const fresh = reviews.filter((r) => !checked.has(r.id));
  if (!fresh.length) return tally;

  // The customer each is about: the Google app's own match, else exactly one customer of that name.
  const keys = [...new Set(fresh.filter((r) => !r.client_id && !r.reviewer_anonymous).map((r) => nameKey(r.reviewer_name)).filter((k): k is string => Boolean(k)))];
  const named: Array<{ id: string; display_name: string }> = [];
  for (const part of chunks(keys)) named.push(...must(await admin.from("clients").select("id, display_name").eq("company_id", companyId).in("name_key", part)));
  const clientOf = (r: (typeof fresh)[number]) => r.client_id ?? (r.reviewer_anonymous ? null : matchClientByName(r.reviewer_name, named));
  const clientIds = [...new Set(fresh.map(clientOf).filter((id): id is string => Boolean(id)))];

  // Their jobs' visits, who was on them, and who clocked in.
  const jobs: Array<{ id: string; client_id: string }> = [];
  for (const part of chunks(clientIds)) jobs.push(...(await allRows((f, t) => admin.from("jobs").select("id, client_id").eq("company_id", companyId).in("client_id", part).order("id").range(f, t))));
  // Only the visits that can be "the latest job" matter: worked ones (finished or under way). Read
  // every page, so a long-standing customer's newest visit is never cut off.
  const visits: Array<{ id: string; job_id: string | null; scheduled_on: string | null; completed_at: string | null; status: string; kind: string; crew_id: string | null }> = [];
  for (const part of chunks(jobs.map((j) => j.id)))
    visits.push(...(await allRows((f, t) => admin.from("visits").select("id, job_id, scheduled_on, completed_at, status, kind, crew_id").eq("company_id", companyId).in("job_id", part).in("status", WORKED).order("id").range(f, t))));
  const assignees: Array<{ visit_id: string; user_id: string }> = [];
  const clocked: Array<{ visitId: string | null; userId: string }> = [];
  for (const part of chunks(visits.map((v) => v.id))) {
    assignees.push(...(await allRows((f, t) => admin.from("visit_assignees").select("visit_id, user_id").eq("company_id", companyId).in("visit_id", part).order("visit_id").order("user_id").range(f, t))));
    for (const e of await allRows((f, t) => admin.from("time_entries").select("id, visit_id, user_id").eq("company_id", companyId).in("visit_id", part).order("id").range(f, t))) clocked.push({ visitId: e.visit_id, userId: e.user_id });
  }
  const crews = new Map<string, string[]>();
  const crewIds = [...new Set(visits.map((v) => v.crew_id).filter((id): id is string => Boolean(id)))];
  for (const part of chunks(crewIds))
    for (const m of await allRows((f, t) => admin.from("crew_members").select("crew_id, user_id").eq("company_id", companyId).in("crew_id", part).order("crew_id").order("user_id").range(f, t))) crews.set(m.crew_id, [...(crews.get(m.crew_id) ?? []), m.user_id]);
  // Who can earn a review: people still on the team, not subcontractors (they aren't on the team
  // list the office ticks from, so a sub put on by the guess could never be unticked).
  const active = new Set(must(await admin.from("memberships").select("user_id, active, role").eq("company_id", companyId)).filter((m) => m.active && m.role !== "subcontractor").map((m) => m.user_id));
  const clientOfJob = new Map(jobs.map((j) => [j.id, j.client_id]));
  const people = new Map<string, string[]>();
  for (const a of assignees) people.set(a.visit_id, [...(people.get(a.visit_id) ?? []), a.user_id]);
  const visitsOf = (clientId: string): CrewVisit[] =>
    visits
      .filter((v) => v.job_id && clientOfJob.get(v.job_id) === clientId)
      .map((v) => ({ id: v.id, jobId: v.job_id, day: v.scheduled_on ?? (v.completed_at ? localDate(new Date(v.completed_at), tz) : null), status: v.status, kind: v.kind, crewId: v.crew_id, assignees: people.get(v.id) ?? [] }));

  for (const r of fresh) {
    tally.looked++;
    // Someone chose already (before the server got to it): theirs stands.
    if (credited.has(r.id)) {
      must(await admin.from("review_credit_checks").upsert({ google_review_id: r.id, company_id: companyId, state: "hand" }, { onConflict: "google_review_id" }));
      continue;
    }
    const client = clientOf(r);
    const crew = client ? latestJobCrew({ visits: visitsOf(client), crews, clocked, onDay: reviewDay(r.posted_at, tz), active }) : null;
    const userIds = crew?.userIds ?? [];
    if (userIds.length) {
      must(await admin.from("review_credits").insert(userIds.map((user_id) => ({ company_id: companyId, google_review_id: r.id, user_id, auto: true }))));
      tally.credited++;
    } else tally.nobody++;
    must(await admin.from("review_credit_checks").upsert({ google_review_id: r.id, company_id: companyId, state: userIds.length ? "auto" : "none" }, { onConflict: "google_review_id" }));
  }
  return tally;
}

/**
 * Per team member, the reviews credited to them from `from` to `to` (company days, both
 * included), both kinds, by the review's own day: for the office Mac's payroll page.
 */
export async function reviewCreditsFor(admin: Db, companyId: string, from: string, to: string) {
  const company = must(await admin.from("companies").select("timezone, settings").eq("id", companyId).maybeSingle()) as { timezone?: string; settings?: unknown } | null;
  const tz = company?.timezone || "America/New_York";
  const start = zonedTimeToUtc(from, "00:00", tz).toISOString();
  const end = zonedTimeToUtc(addDays(to, 1), "00:00", tz).toISOString();
  const [logged, google, members] = await Promise.all([
    admin.from("logged_reviews").select("id, reviewed_on, rating, reviewer_name, client_id, source").eq("company_id", companyId).gte("reviewed_on", from).lte("reviewed_on", to).then(must),
    // Deleted on Google: not a review any more. (The words aren't sent, so a copy the sync stopped seeing still counts.)
    admin.from("reviews").select("id, posted_at, rating, reviewer_name, reviewer_anonymous, client_id").eq("company_id", companyId).is("deleted_at", null).gte("posted_at", start).lt("posted_at", end).then(must),
    admin.from("memberships").select("user_id").eq("company_id", companyId).then(must),
  ]);
  const credits = new Map<string, string[]>();
  const add = (reviewId: string | null, userId: string) => reviewId && credits.set(reviewId, [...(credits.get(reviewId) ?? []), userId]);
  for (const part of chunks(logged.map((r) => r.id))) for (const c of must(await admin.from("review_credits").select("logged_review_id, user_id").eq("company_id", companyId).in("logged_review_id", part))) add(c.logged_review_id, c.user_id);
  for (const part of chunks(google.map((r) => r.id))) for (const c of must(await admin.from("review_credits").select("google_review_id, user_id").eq("company_id", companyId).in("google_review_id", part))) add(c.google_review_id, c.user_id);
  const clientIds = [...new Set([...logged, ...google].map((r) => r.client_id).filter((id): id is string => Boolean(id)))];
  const clients = new Map<string, string>();
  for (const part of chunks(clientIds)) for (const c of must(await admin.from("clients").select("id, display_name").eq("company_id", companyId).in("id", part))) clients.set(c.id, c.display_name);
  const reviews: CreditReview[] = [
    ...logged.map((r) => ({ kind: "logged" as const, id: r.id, day: r.reviewed_on, rating: r.rating, reviewer: r.reviewer_name, clientId: r.client_id, clientName: r.client_id ? clients.get(r.client_id) ?? null : null, text: null, source: r.source, credited: credits.get(r.id) ?? [] })),
    ...google.map((r) => ({ kind: "google" as const, id: r.id, day: reviewDay(r.posted_at, tz), rating: r.rating, reviewer: r.reviewer_anonymous ? null : r.reviewer_name, clientId: r.client_id, clientName: r.client_id ? clients.get(r.client_id) ?? null : null, text: null, source: "google", credited: credits.get(r.id) ?? [] })),
  ];
  // The team, and anyone credited who has left it since (by name, so their reviews are still paid).
  const userIds = [...new Set([...members.map((m) => m.user_id), ...[...credits.values()].flat()])];
  const profiles: Array<{ user_id: string; full_name: string; email: string | null }> = [];
  for (const part of chunks(userIds)) profiles.push(...must(await admin.from("profiles").select("user_id, full_name, email").in("user_id", part)));
  return {
    from,
    to,
    time_zone: tz,
    bonus_per_review: reviewBonus(company?.settings),
    reviews: reviews.length,
    reviews_without_credit: reviews.filter((r) => r.credited.length === 0).length,
    members: payrollCredits(reviews, profiles.map((p) => ({ userId: p.user_id, displayName: p.full_name, email: p.email }))),
  };
}

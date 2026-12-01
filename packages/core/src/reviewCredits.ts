/**
 * Review bonuses: who earned each review, and what it pays. Used by the home page's Weekly reviews
 * card (apps/web/src/features/home/glance/ReviewsCard.tsx), the crew's own home, the Google reviews
 * sync (apps/api/src/services/reviewCredits.ts) and the payroll read for the office Mac
 * (GET /api/off-site/review-credits). No database or screen in here, so every rule is unit tested
 * (packages/core/test/reviewCredits.test.ts).
 *
 * Plain-English rules, for Will:
 *   * A review is either one typed in on the home page ("Log a review": Google, Facebook or other)
 *     or one the Google Business Profile app brought in by itself. Both count the same.
 *   * Weeks are Monday to Sunday in the company's time zone, by the review's date (a Google review:
 *     the day it was posted, there).
 *   * "Who earned it": the people credited with a review. Each one earns the whole bonus (it isn't
 *     split): 3 people on a 5-star review at $10 is $10 each.
 *   * The usual guess is everyone who worked that customer's most recent job: the people on its
 *     visits (or the visit's crew when nobody is named on it) and anyone who clocked in to it, for
 *     the latest job with a visit finished or under way in the 60 days up to the review. Nobody when
 *     there's no such job, and then the card asks "Who earned it?".
 *   * A Google review is matched to a customer by the match the app already made (Marketing →
 *     Reviews, automatic or by hand), else by name: the reviewer's name the same as exactly one
 *     customer's, ignoring capitals, accents and spaces.
 *   * The bonus per review is a company setting (Settings → Sales goals), $10 unless changed.
 */
import { addDays, localDate } from "./time";
import { mondayOf } from "./pay";
import { nameKey } from "./reviews";

/* ------------------------------------------------------------ The setting */

/** The bonus per review when the business hasn't set one. */
export const DEFAULT_REVIEW_BONUS = 10;
/** The most a review can be set to pay (a typo guard). */
export const MAX_REVIEW_BONUS = 1000;

/** The bonus per review from the company's settings (settings.review_bonus), else $10. */
export function reviewBonus(settings: unknown): number {
  const raw = settings && typeof settings === "object" ? (settings as Record<string, unknown>).review_bonus : undefined;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= MAX_REVIEW_BONUS ? Math.round(n * 100) / 100 : DEFAULT_REVIEW_BONUS;
}

/* ------------------------------------------------------------ Reviews */

export const REVIEW_SOURCES = [
  { key: "google", label: "Google" },
  { key: "facebook", label: "Facebook" },
  { key: "other", label: "Other" },
] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number]["key"];
export const isReviewSource = (value: unknown): value is ReviewSource => REVIEW_SOURCES.some((s) => s.key === value);
export const sourceLabel = (source: string) => REVIEW_SOURCES.find((s) => s.key === source)?.label ?? "Other";

/** A review as the card and the payroll read see it, whichever kind. */
export interface CreditReview {
  /** "logged" (typed in) or "google" (brought in by the Google app). */
  kind: "logged" | "google";
  id: string;
  /** The company's day of the review. */
  day: string;
  rating: number | null;
  reviewer: string | null;
  clientId: string | null;
  clientName: string | null;
  text: string | null;
  source: string;
  /** The people credited with it. */
  credited: readonly string[];
  /** Credited by the app's guess (the latest job's crew), not by a person. */
  auto?: boolean;
}

/** How many reviews from each of the last `weeks` weeks (oldest first), up to the week `today` is in. */
export function weeklyCounts(reviews: readonly Pick<CreditReview, "day">[], today: string, weeks = 8): Array<{ from: string; to: string; count: number }> {
  const thisWeek = mondayOf(today);
  return Array.from({ length: weeks }, (_, i) => {
    const from = addDays(thisWeek, -7 * (weeks - 1 - i));
    const to = addDays(from, 6);
    return { from, to, count: reviews.filter((r) => r.day >= from && r.day <= to).length };
  });
}

/** The reviews in a range of days, newest first. */
export const reviewsIn = <R extends Pick<CreditReview, "day" | "id">>(reviews: readonly R[], from: string, to: string): R[] =>
  reviews.filter((r) => r.day >= from && r.day <= to).sort((a, b) => b.day.localeCompare(a.day) || a.id.localeCompare(b.id));

/** A review nobody has been credited with yet: the card asks "Who earned it?". */
export const needsCredit = (r: Pick<CreditReview, "credited">) => r.credited.length === 0;

/**
 * Each person's reviews in the list and what they earned: count × the bonus (each credited person
 * earns the whole bonus). Most reviews first, then by name. People not in `names` are "Team member".
 */
export function bonusTotals(reviews: readonly Pick<CreditReview, "credited">[], bonus: number, names: ReadonlyMap<string, string> = new Map()) {
  const counts = new Map<string, number>();
  for (const r of reviews) for (const id of new Set(r.credited)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts]
    .map(([userId, count]) => ({ userId, name: names.get(userId) ?? "Team member", count, amount: Math.round(count * bonus * 100) / 100 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}

/** One person's reviews in a range and their bonus: the crew's own line on their home page. */
export function ownReviews(credits: ReadonlyArray<{ userId: string; day: string }>, userId: string, range: { from: string; to: string }, bonus: number) {
  const count = credits.filter((c) => c.userId === userId && c.day >= range.from && c.day <= range.to).length;
  return { count, amount: Math.round(count * bonus * 100) / 100 };
}

/** The first word of a name ("Mike" from "Mike Lee"), or "" for none. */
export const firstName = (name: string | null | undefined): string => (name ?? "").trim().split(/\s+/)[0] ?? "";

/** The first 160 characters of a review's words, cut at a word, with "…" when cut. */
export function shortText(text: string | null | undefined, max = 160): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, "")}…`;
}

/** A Google review's company day, from when it was posted. */
export const reviewDay = (postedAt: string, timeZone: string): string => localDate(new Date(postedAt), timeZone);

/* ------------------------------------------------------------ Matching a reviewer to a customer */

/**
 * The one customer whose name is the reviewer's, ignoring capitals, accents, punctuation and extra
 * spaces (reviews.ts nameKey, as the database's clients.name_key). Null for no name, nobody, or more
 * than one customer of that name (a guess between two is no match).
 */
export function matchClientByName(reviewer: string | null | undefined, clients: ReadonlyArray<{ id: string; display_name: string }>): string | null {
  const key = nameKey(reviewer);
  if (!key) return null;
  const found = clients.filter((c) => nameKey(c.display_name) === key);
  return found.length === 1 ? found[0]!.id : null;
}

/* ------------------------------------------------------------ Who earned it: the usual guess */

/** How far back a customer's job counts as "the job the review is about". */
export const CREDIT_LOOKBACK_DAYS = 60;
/** The visit statuses that mean the crew worked it (or is working it). */
export const WORKED = ["completed", "in_progress"];

/** A customer's visit as the guess reads it. */
export interface CrewVisit {
  id: string;
  jobId: string | null;
  /** The company's day it's on. */
  day: string | null;
  status: string;
  kind?: string | null;
  crewId: string | null;
  /** The people listed on the visit. */
  assignees: readonly string[];
}

/**
 * Everyone who worked a customer's most recent job, for crediting a review dated `onDay`: the job
 * of the latest job visit finished or under way in the 60 days up to that day (ties: the later id,
 * so it's always the same answer), and the people on that job's worked visits in those days: the
 * people listed on each (else its crew's members) and whoever clocked in to it. Null when there's
 * no such job. `active` (when given) keeps only people still on the team.
 */
export function latestJobCrew(input: {
  visits: readonly CrewVisit[];
  crews: ReadonlyMap<string, readonly string[]>;
  /** Who clocked in to which visit. */
  clocked: ReadonlyArray<{ visitId: string | null; userId: string }>;
  onDay: string;
  lookbackDays?: number;
  active?: ReadonlySet<string>;
}): { jobId: string; userIds: string[] } | null {
  const since = addDays(input.onDay, -(input.lookbackDays ?? CREDIT_LOOKBACK_DAYS));
  const worked = input.visits.filter((v) => v.jobId && (v.kind ?? "job") === "job" && WORKED.includes(v.status) && v.day !== null && v.day >= since && v.day <= input.onDay);
  if (!worked.length) return null;
  const latest = [...worked].sort((a, b) => b.day!.localeCompare(a.day!) || b.id.localeCompare(a.id))[0]!;
  const jobVisits = worked.filter((v) => v.jobId === latest.jobId);
  const ids = new Set(jobVisits.map((v) => v.id));
  const people = new Set<string>();
  for (const v of jobVisits) for (const id of v.assignees.length ? v.assignees : v.crewId ? input.crews.get(v.crewId) ?? [] : []) people.add(id);
  for (const c of input.clocked) if (c.visitId && ids.has(c.visitId)) people.add(c.userId);
  const userIds = [...people].filter((id) => !input.active || input.active.has(id)).sort();
  return { jobId: latest.jobId!, userIds };
}

/* ------------------------------------------------------------ The payroll read */

export interface PayrollMember {
  userId: string;
  displayName: string;
  email: string | null;
}

/**
 * Per team member, the reviews credited to them in the list (each review once per person), for the
 * office Mac's payroll page: their name, first name and email, how many, and each review's date,
 * stars, the customer's first name only and where it was left. Members with none are left out. Most
 * reviews first, then by name.
 */
export function payrollCredits(reviews: readonly CreditReview[], members: readonly PayrollMember[]) {
  const byId = new Map(members.map((m) => [m.userId, m]));
  const out = new Map<string, { display_name: string; first_name: string; email: string | null; count: number; reviews: Array<{ date: string; stars: number | null; customer_first_name: string | null; source: string }> }>();
  const sorted = [...reviews].sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  for (const r of sorted) {
    for (const userId of new Set(r.credited)) {
      const m = byId.get(userId);
      const name = m?.displayName || "Team member";
      const row = out.get(userId) ?? { display_name: name, first_name: firstName(name), email: m?.email ?? null, count: 0, reviews: [] };
      row.count++;
      row.reviews.push({ date: r.day, stars: r.rating, customer_first_name: firstName(r.clientName ?? r.reviewer) || null, source: r.source });
      out.set(userId, row);
    }
  }
  return [...out.entries()]
    .map(([user_id, row]) => ({ user_id, ...row }))
    .sort((a, b) => b.count - a.count || a.display_name.localeCompare(b.display_name) || a.user_id.localeCompare(b.user_id));
}

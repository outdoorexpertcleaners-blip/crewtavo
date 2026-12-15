/**
 * The owner's "daily glance" home page (apps/web/src/features/home/glance): the sums behind it, kept
 * here with no database or screen in them so every one is unit tested
 * (packages/core/test/homeDashboard.test.ts).
 *
 * Plain-English summary of each number, for Will:
 *   * Sold: quotes that were won (approved, or approved and made into a job), dated the day they
 *     were won, the way the sales board dates its Closed-Won column (salesDates.ts cardDate). Only
 *     quotes that are sales count (salesDates.ts countsAsSale): GoHighLevel's deals from June 1,
 *     2026, Customer Factor's estimates before then, and every quote made in the app.
 *   * Pace: where sales "should" be by today if the month's goal is spread evenly over its days.
 *   * Close rate: of the quotes sent in the last 30 days, the share that has been won so far.
 *   * Average ticket: what the quotes won in the last 30 days were worth, divided by how many.
 *   * Cost per customer: the ad spend typed in for the month, divided by the new customers won that
 *     month (people whose first-ever win it is, and who had no finished job before it).
 *   * Follow-ups: quotes sent and still waiting for an answer, by how long they've waited. Only
 *     quotes sent since June 1, 2026 (and never more than a year back): the hundreds of old Customer
 *     Factor estimates nobody answered aren't follow-ups any more.
 *   * Money owed: invoices still unpaid (deposits included), with how many days late each one is.
 *   * Accepted: quotes clients said yes to that still need the office: not made into a job yet, or
 *     made into one with no visit booked. Newest first. The approved estimates brought in from
 *     Customer Factor and GoHighLevel are history and never show, unless approved in the app since.
 *   * Today's schedule: today's visits, a column per crew, and the estimate appointments from the
 *     calendars connected in Settings → Calendars (Google Calendar).
 * Every date is the company's own day (YYYY-MM-DD in its time zone), never the computer's.
 */
import type { Brand } from "./pipeline";
import { proposalBrand } from "./proposal";
import { countsAsSale, TRACKING_STARTED } from "./salesDates";
import { addDays, localDate } from "./time";

/* ------------------------------------------------------------ The brand switch */

/** What the switch at the top shows: both brands, or one. */
export type BrandChoice = Brand | "both";
export const BRAND_CHOICES: ReadonlyArray<{ key: BrandChoice; label: string }> = [
  { key: "both", label: "Both" },
  { key: "lights", label: "Christmas Lights" },
  { key: "washing", label: "Pressure Washing" },
];
export const isBrandChoice = (value: unknown): value is BrandChoice => value === "both" || value === "washing" || value === "lights";

/** Whether something of `brand` shows under the switch's `choice`. Something of no known brand shows only under Both. */
export const inBrand = (brand: Brand | null | undefined, choice: BrandChoice): boolean => choice === "both" || brand === choice;

/** A guess at a brand from words (a job's title and lines, an invoice's subject): lights when one is a lighting job, else washing. */
export const brandOfWords = (...words: ReadonlyArray<string | null | undefined>): Brand => proposalBrand(words.filter((w): w is string => Boolean(w)).map((name) => ({ name })));

/* ------------------------------------------------------------ Days and months */

/** The first day of the month `day` is in ("2026-12-01"). */
export const monthOf = (day: string): string => `${day.slice(0, 7)}-01`;

/** How many days the month of `day` has. */
export const daysInMonth = (day: string): number => {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** The first day of the month `n` months after (or before, when negative) the month of `day`. */
export function addMonths(day: string, n: number): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD): positive when `to` is later. */
export const daysFrom = (from: string, to: string): number => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** A span of the company's days, both ends included. */
export interface DayRange {
  from: string;
  to: string;
}
const within = (day: string | null, r: DayRange) => day !== null && day >= r.from && day <= r.to;

/**
 * The windows the tiles compare: this month so far and the same days of last month and of the same
 * month last year (a month shorter than today's day stops at its last day), the last 30 days and
 * the 30 before them.
 */
export function windows(today: string) {
  const day = Number(today.slice(8));
  const sameDays = (start: string): DayRange => ({ from: start, to: `${start.slice(0, 8)}${String(Math.min(day, daysInMonth(start))).padStart(2, "0")}` });
  const lastMonth = addMonths(today, -1);
  return {
    month: { from: monthOf(today), to: today },
    lastMonthSoFar: sameDays(lastMonth),
    lastMonth: { from: lastMonth, to: addDays(monthOf(today), -1) },
    lastYearSoFar: sameDays(addMonths(today, -12)),
    last30: { from: addDays(today, -29), to: today },
    prior30: { from: addDays(today, -59), to: addDays(today, -30) },
  };
}

/* ------------------------------------------------------------ Quotes as sales */

/** A quote as the home page reads it. `value` is what it's worth (salesboard listPrice: its total, or its cheapest option until it's signed). */
export interface SaleQuote {
  id: string;
  clientId: string | null;
  status: string;
  value: number;
  brand: Brand;
  sourceId?: string | null;
  createdAt: string;
  sentAt?: string | null;
  approvedAt?: string | null;
  convertedAt?: string | null;
}

const WON = ["approved", "converted"];
/** Sent and still waiting for the client's answer. */
export const WAITING = ["sent", "changes_requested"];

/** Only the quotes that are sales (salesDates.ts countsAsSale), as the sales board counts them. */
export const saleQuotes = <Q extends SaleQuote>(quotes: readonly Q[], tz: string): Q[] =>
  quotes.filter((q) => q.status !== "archived" && countsAsSale({ source_id: q.sourceId ?? null, sent_at: q.sentAt ?? null, created_at: q.createdAt }, tz));

/** The day a quote was won (the sales board's Closed-Won date), or null when it hasn't been. */
export function wonOn(q: SaleQuote, tz: string): string | null {
  if (!WON.includes(q.status)) return null;
  return localDate(new Date(q.approvedAt ?? q.convertedAt ?? q.sentAt ?? q.createdAt), tz);
}

/** The day a quote went to the client (else the day it was started), or null for one never sent (a draft). */
export function sentOn(q: SaleQuote, tz: string): string | null {
  if (q.status === "draft") return null;
  return localDate(new Date(q.sentAt ?? q.createdAt), tz);
}

/** Quotes won in the range, for the brand: how many, what they're worth, and for whom. */
export function sold(quotes: readonly SaleQuote[], range: DayRange, tz: string, brand: BrandChoice) {
  let count = 0;
  let value = 0;
  for (const q of quotes) {
    if (!inBrand(q.brand, brand) || !within(wonOn(q, tz), range)) continue;
    count++;
    value += q.value;
  }
  return { count, value: round(value) };
}

/**
 * Close rate: of the quotes sent in the range (for the brand), how many are won now. Lost and
 * still-open ones count against it, so a month full of unanswered quotes reads low until they're
 * answered. Null with nothing sent.
 */
export function closeRate(quotes: readonly SaleQuote[], range: DayRange, tz: string, brand: BrandChoice) {
  let sent = 0;
  let won = 0;
  let lost = 0;
  let open = 0;
  for (const q of quotes) {
    if (!inBrand(q.brand, brand) || !within(sentOn(q, tz), range)) continue;
    sent++;
    if (WON.includes(q.status)) won++;
    else if (q.status === "lost") lost++;
    else if (WAITING.includes(q.status)) open++;
  }
  return { sent, won, lost, open, rate: sent ? won / sent : null };
}

/** Average ticket: what the quotes won in the range were worth, divided by how many. Null with none won. */
export function averageTicket(quotes: readonly SaleQuote[], range: DayRange, tz: string, brand: BrandChoice) {
  const s = sold(quotes, range, tz, brand);
  return { ...s, average: s.count ? round(s.value / s.count) : null };
}

/**
 * New customers won in the range: clients whose first-ever won quote (of any brand: someone who
 * bought washing last year isn't new when they buy lights) falls in it, counted for the brand of
 * that win. `quotes` should be every won quote the business has, so "first" means first.
 * `firstJob` (client → the day of their first finished job) keeps out clients who were customers
 * before it: many Customer Factor customers have only their old jobs in the app, no won quote, and
 * their first GoHighLevel deal isn't a new customer.
 */
export function newCustomers(quotes: readonly SaleQuote[], range: DayRange, tz: string, brand: BrandChoice, firstJob?: ReadonlyMap<string, string>): number {
  const first = new Map<string, { day: string; brand: Brand }>();
  for (const q of quotes) {
    const day = wonOn(q, tz);
    if (!day || !q.clientId) continue;
    const had = first.get(q.clientId);
    if (!had || day < had.day) first.set(q.clientId, { day, brand: q.brand });
  }
  let n = 0;
  for (const [client, f] of first) {
    const job = firstJob?.get(client);
    if (job !== undefined && job < f.day) continue;
    if (within(f.day, range) && inBrand(f.brand, brand)) n++;
  }
  return n;
}

/** Cost per customer: ad spend divided by new customers. Null when either is missing (nothing spent, or nobody new). */
export const costPerCustomer = (spend: number | null, customers: number): number | null => (spend === null || spend <= 0 || customers <= 0 ? null : round(spend / customers));

/** What one figure did against an earlier one: up, down or the same, and by how much (a share of the earlier, null when that was 0). */
export function change(now: number | null, before: number | null): { direction: "up" | "down" | "same"; by: number; share: number | null } | null {
  if (now === null || before === null) return null;
  const by = round(now - before);
  return { direction: by > 0 ? "up" : by < 0 ? "down" : "same", by, share: before ? by / Math.abs(before) : null };
}

/* ------------------------------------------------------------ The month's goal */

/**
 * Where this month's sales stand against its goal. "On pace" means sold at least what an even
 * spread of the goal over the month's days would have by the end of today (day N of the month).
 */
export function monthPace(input: { sold: number; goal: number | null; today: string }) {
  const day = Number(input.today.slice(8));
  const days = daysInMonth(input.today);
  if (input.goal === null || input.goal <= 0) return { goal: null, sold: input.sold, day, days, expected: null, onPace: null, behindBy: 0, toGo: null, share: null };
  const expected = round((input.goal * day) / days);
  return {
    goal: input.goal,
    sold: input.sold,
    day,
    days,
    expected,
    onPace: input.sold >= expected,
    behindBy: round(Math.max(0, expected - input.sold)),
    toGo: round(Math.max(0, input.goal - input.sold)),
    share: Math.min(1, input.sold / input.goal),
  };
}

/** A month's goal for a brand, from the saved goals; for Both, the two added (null when neither is set). */
export function goalFor(goals: ReadonlyArray<{ month: string; brand: string; amount: number }>, month: string, brand: BrandChoice): number | null {
  const set = goals.filter((g) => g.month === month && (brand === "both" || g.brand === brand));
  return set.length ? round(set.reduce((s, g) => s + Number(g.amount), 0)) : null;
}

/** Ad spend typed in for a month and brand (Both adds the two); null when nothing was typed in. */
export function spendFor(rows: ReadonlyArray<{ month: string; brand: string; amount: number }>, month: string, brand: BrandChoice): number | null {
  const set = rows.filter((r) => r.month === month && (brand === "both" || r.brand === brand));
  return set.length ? round(set.reduce((s, r) => s + Number(r.amount), 0)) : null;
}

/* ------------------------------------------------------------ Follow-ups */

export type FollowUpRange = "3" | "7" | "30";
export const FOLLOW_UP_RANGES: ReadonlyArray<{ key: FollowUpRange; label: string }> = [
  { key: "3", label: "3 days" },
  { key: "7", label: "7 days" },
  { key: "30", label: "30+ days" },
];

/**
 * The first day a quote has to have been sent on to be a follow-up: June 1, 2026 (when the business
 * started tracking sales; before it, Customer Factor's hundreds of unanswered estimates), and never
 * more than a year back.
 */
export const followUpSince = (today: string): string => {
  const yearAgo = addDays(today, -365);
  return yearAgo > TRACKING_STARTED ? yearAgo : TRACKING_STARTED;
};

/** Which follow-up group a quote open `days` belongs to: 3 to 6 days, 7 to 29, 30 and up; null under 3 (too soon to chase). */
export const followUpRange = (days: number): FollowUpRange | null => (days >= 30 ? "30" : days >= 7 ? "7" : days >= 3 ? "3" : null);

export interface FollowUpQuote extends SaleQuote {
  client: string;
  source: string | null;
  /** A GoHighLevel deal: it opens the client, as a deal isn't a quote to open. */
  deal: boolean;
}

/**
 * The quotes sent and still waiting, for the brand: how many and what's at stake in each group, the
 * top `top` of each group by value (then the longest waiting), and everything still open. Only
 * quotes sent on or after `since` (followUpSince: June 1, 2026, at most a year back) count, here
 * and in "Quotes waiting".
 */
export function followUps<Q extends FollowUpQuote>(quotes: readonly Q[], today: string, tz: string, brand: BrandChoice, top = 8, since = followUpSince(today)) {
  const groups: Record<FollowUpRange, Array<Q & { days: number }>> = { "3": [], "7": [], "30": [] };
  let openCount = 0;
  let openValue = 0;
  for (const q of quotes) {
    if (!WAITING.includes(q.status) || !inBrand(q.brand, brand)) continue;
    const sent = sentOn(q, tz);
    if (!sent || sent < since) continue;
    openCount++;
    openValue += q.value;
    const days = Math.max(0, daysFrom(sent, today));
    const range = followUpRange(days);
    if (range) groups[range].push({ ...q, days });
  }
  const summary = (key: FollowUpRange) => {
    const rows = groups[key].sort((a, b) => b.value - a.value || b.days - a.days || a.id.localeCompare(b.id));
    return { count: rows.length, value: round(rows.reduce((s, r) => s + r.value, 0)), rows: rows.slice(0, top) };
  };
  return { "3": summary("3"), "7": summary("7"), "30": summary("30"), open: { count: openCount, value: round(openValue) } };
}

/* ------------------------------------------------------------ Leads */

export interface Lead {
  id: string;
  clientId: string;
  createdAt: string;
  status: string;
  stage?: string | null;
  brand: Brand;
  /** Whether a quote has been started for it (any status). */
  quoted: boolean;
}

/** Lead statuses still open (requests). */
export const OPEN_LEAD = ["new", "assessment_scheduled", "assessment_complete"];
/** Someone who waited longer than this for a first reply makes the "Not contacted" cell red. */
export const CONTACT_WITHIN_MIN = 15;
/** Leads older than this aren't chased on the home page (the leads brought in from GoHighLevel are history). */
export const CONTACT_LOOKBACK_DAYS = 14;

/** Leads that came in today (`today` the company's day), for the brand. */
export const leadsOn = (leads: readonly Lead[], today: string, tz: string, brand: BrandChoice): number =>
  leads.filter((l) => inBrand(l.brand, brand) && localDate(new Date(l.createdAt), tz) === today).length;

/**
 * Leads nobody has reached out to: still new, in the first stages ("Inbound" or "Hot", or no stage
 * yet), from the last 14 days, with no text, email or call out to the client since the lead came in
 * (`contacts`: when each outbound message went, by client). With how long the longest has waited, in
 * minutes, and whether anyone has waited past 15.
 */
export function notContacted(leads: readonly Lead[], contacts: ReadonlyMap<string, readonly string[]>, now: Date, brand: BrandChoice) {
  const since = now.getTime() - CONTACT_LOOKBACK_DAYS * 86_400_000;
  let count = 0;
  let longest = 0;
  for (const l of leads) {
    if (l.status !== "new" || !inBrand(l.brand, brand)) continue;
    if (l.stage && l.stage !== "inbound" && l.stage !== "hot") continue;
    const at = Date.parse(l.createdAt);
    if (at < since) continue;
    if ((contacts.get(l.clientId) ?? []).some((c) => Date.parse(c) >= at)) continue;
    count++;
    longest = Math.max(longest, Math.floor((now.getTime() - at) / 60_000));
  }
  return { count, longestMin: count ? longest : null, late: count > 0 && longest > CONTACT_WITHIN_MIN };
}

/**
 * Estimates to send: open leads with no quote started that are waiting on a price (the site visit is
 * done, or it's to be quoted without one: "Remote Quote"), and quotes still in draft (`drafts`, for
 * the brand already).
 */
export function estimatesToSend(leads: readonly Lead[], drafts: number, brand: BrandChoice): number {
  const waiting = leads.filter((l) => inBrand(l.brand, brand) && !l.quoted && (l.status === "assessment_complete" || (OPEN_LEAD.includes(l.status) && l.stage === "remote_quote"))).length;
  return waiting + drafts;
}

/** Open leads nobody has priced yet (no quote of any status), for the brand: the follow-ups' "never priced". */
export const neverPriced = (leads: readonly Lead[], brand: BrandChoice): number => leads.filter((l) => OPEN_LEAD.includes(l.status) && !l.quoted && inBrand(l.brand, brand)).length;

/* ------------------------------------------------------------ Money owed */

export interface OwedInvoice {
  id: string;
  number: number | null;
  /** standard, deposit, progress or visits. */
  kind: string;
  client: string;
  dueOn: string | null;
  balance: number;
  brand: Brand;
}

/** Days past an invoice's due date (0 when it isn't due yet, or has no due date). */
export const daysLate = (dueOn: string | null, today: string): number => (dueOn ? Math.max(0, daysFrom(dueOn, today)) : 0);

/**
 * What clients owe, for the brand: every unpaid invoice (deposits included), the part past due,
 * the deposits, and the `top` most overdue (then the biggest).
 */
export function moneyOwed(invoices: readonly OwedInvoice[], today: string, brand: BrandChoice, top = 6) {
  const rows = invoices.filter((i) => i.balance > 0 && inBrand(i.brand, brand)).map((i) => ({ ...i, daysLate: daysLate(i.dueOn, today) }));
  const sum = (list: typeof rows) => ({ count: list.length, total: round(list.reduce((s, r) => s + r.balance, 0)) });
  const late = rows.filter((r) => r.daysLate > 0);
  return {
    ...sum(rows),
    pastDue: sum(late),
    deposits: sum(rows.filter((r) => r.kind === "deposit")),
    rows: [...rows].sort((a, b) => b.daysLate - a.daysLate || b.balance - a.balance || a.id.localeCompare(b.id)).slice(0, top),
  };
}

/* ------------------------------------------------------------ Today's schedule */

export interface ScheduleVisit {
  id: string;
  title: string;
  client: string | null;
  town: string | null;
  /** The company's day it's on. */
  day: string;
  startsAt: string | null;
  endsAt: string | null;
  /** unscheduled, scheduled, en_route, in_progress, completed, cancelled. */
  status: string;
  /**
   * What sort of visit: a job, an assessment (an estimate appointment booked in the app), a task
   * (shop day) or an event (team meeting). Missing means a job.
   */
  kind?: string;
  crewId: string | null;
  crewName: string | null;
  crewColor: string | null;
  /** Who's on it (visitPeople.ts): the people listed on it, else its crew's members. */
  people: ReadonlyArray<{ id: string; name: string }>;
  /** Someone on it has clocked in to it and not out yet. */
  clockedIn: boolean;
  brand: Brand;
  /** What it's worth, when known (its own price, else its job's total once per job). */
  value?: number | null;
  jobId?: string | null;
}

export interface CalendarItem {
  id: string;
  title: string;
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  /** The company's days it covers. */
  startsOn: string;
  endsOn: string;
  location: string | null;
  url: string | null;
  calendar: string;
  color: string | null;
  /** The crew the calendar belongs to (Settings → Calendars): its events go in that crew's column, not under Estimates. */
  crewId?: string | null;
  crewName?: string | null;
}

export type VisitState = "scheduled" | "on_the_way" | "started" | "done" | "late";

/**
 * How a visit stands right now: done once it's completed; started when it's in progress or someone
 * is clocked in to it; on the way once the tech said so; late when its start time has passed with
 * nobody there; else scheduled.
 */
export function visitState(v: Pick<ScheduleVisit, "status" | "startsAt" | "clockedIn">, now: Date): VisitState {
  if (v.status === "completed") return "done";
  if (v.status === "in_progress" || v.clockedIn) return "started";
  if (v.status === "en_route") return "on_the_way";
  if (v.startsAt && Date.parse(v.startsAt) < now.getTime()) return "late";
  return "scheduled";
}

export interface ScheduleGroup {
  /** "crew:<id>", "people:<ids>", "unassigned" or "calendar". */
  key: string;
  name: string;
  color: string | null;
  kind: "crew" | "people" | "unassigned" | "calendar";
  visits: ScheduleVisit[];
  events: CalendarItem[];
}

const byTime = (a: { startsAt: string | null; title: string }, b: { startsAt: string | null; title: string }) =>
  (a.startsAt === null ? 1 : 0) - (b.startsAt === null ? 1 : 0) || (a.startsAt ?? "").localeCompare(b.startsAt ?? "") || a.title.localeCompare(b.title);

/**
 * Today's schedule, a group per crew: a visit goes in its crew's group; one with no crew but people
 * listed on it in a group for those people ("Mike & Jose"); one with neither under "Unassigned".
 * Each group in time order (visits with no time last). Events from a crew's own calendar go in that
 * crew's group. The estimates calendar's events for the day (estimate appointments on Google
 * Calendar) are a group of their own, last. Cancelled visits are left out. Crews come in order of
 * their first visit, then by name.
 */
export function groupSchedule(visits: readonly ScheduleVisit[], events: readonly CalendarItem[], day: string, brand: BrandChoice): ScheduleGroup[] {
  const groups = new Map<string, ScheduleGroup>();
  for (const v of visits) {
    if (v.day !== day || v.status === "cancelled" || !inBrand(v.brand, brand)) continue;
    let key: string;
    let group: Omit<ScheduleGroup, "visits" | "events">;
    if (v.crewId) {
      key = `crew:${v.crewId}`;
      group = { key, name: v.crewName ?? "Crew", color: v.crewColor, kind: "crew" };
    } else if (v.people.length) {
      const people = [...v.people].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      key = `people:${people.map((p) => p.id).join(",")}`;
      group = { key, name: people.map((p) => p.name.split(" ")[0] || p.name).join(" & "), color: null, kind: "people" };
    } else {
      key = "unassigned";
      group = { key, name: "Unassigned", color: null, kind: "unassigned" };
    }
    const g = groups.get(key) ?? { ...group, visits: [], events: [] };
    g.visits.push(v);
    groups.set(key, g);
  }
  // A crew's own calendar: its events in the crew's column (a column of its own if the crew has no visits).
  for (const e of eventsOn(events, day, brand)) {
    if (!e.crewId) continue;
    const key = `crew:${e.crewId}`;
    const g = groups.get(key) ?? { key, name: e.crewName ?? "Crew", color: null, kind: "crew" as const, visits: [], events: [] };
    g.events.push(e);
    groups.set(key, g);
  }
  const first = (g: ScheduleGroup) => [...g.visits, ...g.events].sort(byTime)[0]!;
  const out = [...groups.values()].map((g) => ({ ...g, visits: g.visits.sort(byTime) }));
  out.sort((a, b) => Number(a.kind === "unassigned") - Number(b.kind === "unassigned") || byTime(first(a), first(b)) || a.name.localeCompare(b.name));
  const today = calendarOn(events, day, brand);
  if (today.length) out.push({ key: "calendar", name: "Estimates (Google Calendar)", color: null, kind: "calendar", visits: [], events: today });
  return out;
}

/** Every connected calendar's events on a day, in time order (all-day ones first), for the brand (see calendarOn). */
function eventsOn(events: readonly CalendarItem[], day: string, brand: BrandChoice): CalendarItem[] {
  return events
    .filter((e) => e.startsOn <= day && e.endsOn >= day && inBrand(brandOfWords(e.title), brand))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || byTime(a, b));
}

/**
 * The estimates calendar's events on a day (the calendars not tied to a crew), in time order
 * (all-day ones first), for the brand: an event is lights when its title says so (wreaths,
 * Christmas lights …), else washing, as a quote with no brand set is.
 */
export const calendarOn = (events: readonly CalendarItem[], day: string, brand: BrandChoice): CalendarItem[] => eventsOn(events, day, brand).filter((e) => !e.crewId);

/** A visit's sort, with no sort meaning a job. */
export const visitKind = (v: Pick<ScheduleVisit, "kind">): string => v.kind ?? "job";

/**
 * A day's count of jobs and of estimate appointments: jobs are visits of the job sort; estimates are
 * the app's own estimate visits (assessments) plus the estimates calendar's events. Tasks and team
 * events count as neither.
 */
export function dayCounts(visits: readonly ScheduleVisit[], events: readonly CalendarItem[], day: string, brand: BrandChoice) {
  const on = visits.filter((v) => v.day === day && v.status !== "cancelled" && inBrand(v.brand, brand));
  return {
    jobs: on.filter((v) => visitKind(v) === "job").length,
    estimates: on.filter((v) => visitKind(v) === "assessment").length + calendarOn(events, day, brand).length,
  };
}

/** Tomorrow's line under the schedule: its jobs, and its estimate appointments (the app's and the calendar's). */
export const tomorrowCounts = (visits: readonly ScheduleVisit[], events: readonly CalendarItem[], tomorrow: string, brand: BrandChoice) => dayCounts(visits, events, tomorrow, brand);

/** The crews out today: groups with a job (or estimate visit) started, on the way or done. Tasks and team events don't count. */
export function crewsOut(groups: readonly ScheduleGroup[], now: Date): number {
  return groups.filter((g) => g.kind !== "calendar" && g.visits.some((v) => ["job", "assessment"].includes(visitKind(v)) && ["started", "on_the_way", "done"].includes(visitState(v, now)))).length;
}

/**
 * Booked work over the next days (`range`): what the job visits scheduled in it are worth (estimate
 * visits, tasks and team events aren't booked work). A visit with
 * its own price counts that; the others count their job's total once per job (a job of four visits
 * isn't four jobs' worth).
 */
export function bookedValue(visits: ReadonlyArray<Pick<ScheduleVisit, "day" | "status" | "brand" | "value" | "jobId" | "kind"> & { price?: number | null }>, range: DayRange, brand: BrandChoice): { count: number; value: number } {
  const jobs = new Set<string>();
  let value = 0;
  let count = 0;
  for (const v of visits) {
    if (!within(v.day, range) || visitKind(v) !== "job" || ["cancelled", "completed"].includes(v.status) || !inBrand(v.brand, brand)) continue;
    count++;
    if (v.price != null) value += Number(v.price);
    else if (v.jobId && !jobs.has(v.jobId)) {
      jobs.add(v.jobId);
      value += Number(v.value ?? 0);
    }
  }
  return { count, value: round(value) };
}

/* ------------------------------------------------------------ Accepted quotes */

/**
 * What a quote brought in from Customer Factor or GoHighLevel has as its source_id: "cf:…" (a CF
 * estimate) or "ghl:…" (a GHL deal). The same two the Client Hub and Needs attention leave out.
 */
export const IMPORTED_QUOTE_PREFIXES = ["cf:", "ghl:"] as const;
export const isImportedQuote = (sourceId: string | null | undefined): boolean => IMPORTED_QUOTE_PREFIXES.some((p) => Boolean(sourceId?.startsWith(p)));

/**
 * Whether the deposit asked for with a quote has come in:
 *   * paid: its deposit invoice is paid in full;
 *   * part: some of it is paid;
 *   * unpaid: a deposit was asked for (an invoice for it, or a deposit amount on the quote) and none of it is in;
 *   * none: no deposit asked for (or its invoice was voided or written off, and the quote asks for none).
 */
export type DepositState = "paid" | "part" | "unpaid" | "none";

export function depositState(invoice: { status: string; total: number; balance_due: number } | null | undefined, depositAmount: number): DepositState {
  if (invoice && invoice.status !== "void" && invoice.status !== "written_off") {
    if (invoice.status === "paid") return "paid";
    if (invoice.status === "draft") return "unpaid";
    if (invoice.total > 0 && invoice.balance_due <= 0) return "paid";
    return invoice.balance_due < invoice.total ? "part" : "unpaid";
  }
  return depositAmount > 0 ? "unpaid" : "none";
}

/** A quote the client said yes to, as the home page's Accepted card reads it (glance/data.ts loadAccepted). */
export interface AcceptedQuote {
  id: string;
  number: number | null;
  title: string;
  client: string;
  clientId: string | null;
  /** Its total: what was agreed to. */
  value: number;
  brand: Brand;
  /** approved, or converted (made into a job). */
  status: string;
  /** When it was approved (else when it was made into a job). */
  acceptedAt: string;
  sourceId: string | null;
  /**
   * Approved in this app: by the client in the Client Hub, or with Mark approved (either keeps an
   * approval record on the quote). The Customer Factor import brings none, so an imported quote only
   * counts when it was approved here after the import.
   */
  signedInApp: boolean;
  /** A change order: it joins a job that's already there, so there's nothing to convert or schedule. */
  changeOrder: boolean;
  /** The job made from it (a converted quote): whether that job is still open and has a visit booked. */
  job: { id: string; number: number | null; open: boolean; scheduled: boolean } | null;
  deposit: DepositState;
}

/** What's left to do with an accepted quote: make it a job, book the job, or nothing (it's off the card). */
export type AcceptedNext = "convert" | "schedule";

/**
 * Whether an accepted quote is the app's own: made in the app, or brought in from Customer Factor or
 * GoHighLevel and approved in the app since (it then has an approval record). The 767 approved CF
 * estimates (and GHL's won deals) are history: their jobs live in CF. The rule the Accepted card's
 * database filter (glance/data.ts ACCEPTED_FILTER) means, checked again on the rows it sends.
 */
export const isAppAccepted = (q: Pick<AcceptedQuote, "sourceId" | "signedInApp">): boolean => !isImportedQuote(q.sourceId) || q.signedInApp;

/**
 * The app's own accepted quotes among `quotes` (isAppAccepted): a safety net under the database
 * filter, so a filter that lets imported quotes through still can't put them on the card.
 */
export const appAccepted = <Q extends Pick<AcceptedQuote, "sourceId" | "signedInApp">>(quotes: readonly Q[]): Q[] => quotes.filter(isAppAccepted);

export function acceptedNext(q: Pick<AcceptedQuote, "status" | "sourceId" | "signedInApp" | "changeOrder" | "job">): AcceptedNext | null {
  if (!isAppAccepted(q)) return null;
  if (q.changeOrder) return null;
  if (q.status === "approved") return "convert";
  if (q.status === "converted" && q.job && q.job.open && !q.job.scheduled) return "schedule";
  return null;
}

/**
 * The Accepted card: quotes clients have said yes to that still need the office, for the brand.
 * Approved and not yet a job ("Convert to job"), or made into a job that has no visit booked yet
 * ("Schedule"). Newest first; `top` of them, with how many there are in all and what they're worth.
 */
export function acceptedQuotes<Q extends AcceptedQuote>(quotes: readonly Q[], brand: BrandChoice, top = 8) {
  const rows: Array<Q & { next: AcceptedNext }> = [];
  for (const q of quotes) {
    const next = acceptedNext(q);
    if (next && inBrand(q.brand, brand)) rows.push({ ...q, next });
  }
  rows.sort((a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt) || a.id.localeCompare(b.id));
  return {
    count: rows.length,
    value: round(rows.reduce((s, r) => s + r.value, 0)),
    toConvert: rows.filter((r) => r.next === "convert").length,
    toSchedule: rows.filter((r) => r.next === "schedule").length,
    rows: rows.slice(0, top),
  };
}

/** "Accepted today", "Accepted yesterday", "Accepted 3 days ago": the company's days. */
export function acceptedWhen(acceptedAt: string, today: string, tz: string): string {
  const days = Math.max(0, daysFrom(localDate(new Date(acceptedAt), tz), today));
  return days === 0 ? "Accepted today" : days === 1 ? "Accepted yesterday" : `Accepted ${days} days ago`;
}

/* ------------------------------------------------------------ The person's layout */

export const HOME_CARDS = [
  { key: "today", label: "Today" },
  { key: "accepted", label: "Accepted" },
  { key: "schedule", label: "Today's schedule" },
  { key: "kpis", label: "Sales numbers" },
  { key: "month", label: "This month" },
  { key: "crewhours", label: "Revenue per crew-hour" },
  { key: "reviews", label: "Weekly reviews" },
  { key: "followups", label: "Follow-ups" },
  { key: "owed", label: "Money owed" },
  { key: "attention", label: "Needs attention" },
] as const;
export type HomeCard = (typeof HOME_CARDS)[number]["key"];
const CARD_KEYS = HOME_CARDS.map((c) => c.key) as readonly HomeCard[];
const isCard = (value: unknown): value is HomeCard => typeof value === "string" && (CARD_KEYS as readonly string[]).includes(value);

/** The order of the home page's cards and which are hidden, as one person set them in Customize. */
export interface HomeLayout {
  order: HomeCard[];
  hidden: HomeCard[];
}
export const DEFAULT_LAYOUT: HomeLayout = { order: [...CARD_KEYS], hidden: [] };

/**
 * A saved layout made safe to use: cards the app no longer has are dropped, each card once, and
 * cards added since it was saved go where they are by default (after the card before them), shown.
 */
export function readLayout(saved: unknown): HomeLayout {
  const raw = (saved && typeof saved === "object" ? saved : {}) as { order?: unknown; hidden?: unknown };
  const order = [...new Set((Array.isArray(raw.order) ? raw.order : []).filter(isCard))];
  for (const [i, key] of CARD_KEYS.entries()) {
    if (order.includes(key)) continue;
    const before = CARD_KEYS.slice(0, i).reverse().find((k) => order.includes(k));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, key);
  }
  const hidden = [...new Set((Array.isArray(raw.hidden) ? raw.hidden : []).filter(isCard))];
  return { order, hidden };
}

/** The layout with `card` moved to position `to` (0 is first). */
export function moveCard(layout: HomeLayout, card: HomeCard, to: number): HomeLayout {
  const order = layout.order.filter((k) => k !== card);
  order.splice(Math.max(0, Math.min(to, order.length)), 0, card);
  return { ...layout, order };
}

/** The layout with `card` shown when it was hidden, or hidden when it was shown. */
export const toggleCard = (layout: HomeLayout, card: HomeCard): HomeLayout => ({
  ...layout,
  hidden: layout.hidden.includes(card) ? layout.hidden.filter((k) => k !== card) : [...layout.hidden, card],
});

/* ------------------------------------------------------------ Odds and ends */

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/** "45 min", "3 h 5 min", "2 days": how long someone has waited. */
export function waitText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  return `${Math.floor(minutes / 1440)} days`;
}

/**
 * Revenue per crew-hour, for the owner's home page (apps/web/src/features/home/glance,
 * CrewHoursCard.tsx): how many dollars of finished work each hour the crew spent on it brought in.
 * No database or screen in here, so every sum is unit tested (packages/core/test/crewHours.test.ts).
 *
 * Plain-English rules, for Will:
 *   * The week is Monday to Sunday, in the company's own time zone (the same weeks as the Clock and
 *     Timesheets, pay.ts mondayOf).
 *   * Revenue: the job visits finished that week (status "completed"), each on its day (the day it
 *     was scheduled for, else the day it was finished: jobBilling.ts visitDay). A visit is worth its
 *     own price when it has one. Otherwise:
 *       - a job billed by the visit (each visit is billed at the job's price) counts the job's total
 *         for each visit;
 *       - a monthly fixed-price plan counts the month's price split over that month's visits;
 *       - any other job (a one-off) counts what's left of its total after the visits with their own
 *         price, split evenly over its other visits (a two-day job of $2,000 is $1,000 a day).
 *     That's the home page's "booked" figure (homeDashboard.ts bookedValue) made to work a day at a
 *     time, so one job of four visits isn't four jobs' worth.
 *   * Crew-hours, three ways the clock can be kept:
 *       - entries on a visit (time_entries.visit_id) count on that visit;
 *       - the brand clock (the default for the team: washing or lights, on no visit) runs all day
 *         across jobs and only remembers the day's FIRST job, so its time is counted for the whole
 *         brand that day: a day's washing hours against that day's finished washing visits. This
 *         time includes driving between that brand's jobs, because the brand clock doesn't split
 *         it out (fieldData.ts clockTravel);
 *       - entries with the job but no visit and no brand (the older "visits" clock) count on that
 *         job's finished visit that day.
 *     Breaks and the separate Driving clock don't count: the app keeps that travel as paid time "on
 *     no job's costs" (20261113000610_whole_day_clock.sql). Time on a day with no finished visit of
 *     its brand (the job isn't marked done yet) isn't counted either: there's no revenue to set it
 *     against. A clock still running counts up to now, and never more than 16 hours an entry (pay.ts
 *     MAX_ENTRY_HOURS). An entry counts on the company day it started.
 *   * $ per crew-hour: the revenue of the visits that have clock time, divided by that time. A visit
 *     finished with nobody clocked in is still in the revenue, but left out of the average (it'd
 *     make the hour look worth more than it was), and the card says how many were left out.
 *   * Under 1 clocked hour (MIN_CREW_HOURS) there's no $ per crew-hour yet: one $500 job with 10
 *     minutes on the clock would show $3,000 an hour, which says more about the clock than the crew.
 *   * Archived jobs are left out: their visits aren't revenue and the clock time on them isn't
 *     counted (an archived job is one called off or cleaned away, not work to measure).
 *   * Nothing is rounded in here: the card rounds what it shows. Rounding each day and then the week
 *     again drifted the week's hours and rate off the real ones.
 */
import type { BrandChoice, DayRange } from "./homeDashboard";
import { mondayOf, MAX_ENTRY_HOURS } from "./pay";
import type { Brand } from "./pipeline";
import { addDays, localDate } from "./time";

/** The Monday-to-Sunday week `day` is in. */
export const weekOf = (day: string): DayRange => {
  const from = mondayOf(day);
  return { from, to: addDays(from, 6) };
};

/** The seven days of the week starting on `monday`. */
export const weekDays = (monday: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

/** The week before the one `day` is in. */
export const lastWeekOf = (day: string): DayRange => weekOf(addDays(mondayOf(day), -7));

/** A visit as these sums read it. */
export interface WorkVisit {
  id: string;
  jobId: string | null;
  /** The company's day it's on (jobBilling.ts visitDay). */
  day: string | null;
  status: string;
  /** job, assessment, task or event; missing means a job. */
  kind?: string | null;
  price: number | null;
  brand: Brand;
}

/** A job as these sums read it: what its lines add up to, and how it's billed. */
export interface WorkJob {
  id: string;
  total: number;
  /** Each visit is billed at the job's price (jobBilling.ts billsByVisit). */
  perVisit: boolean;
  /** A monthly fixed-price plan (jobBilling.ts monthlyPlan): the price is the month's. */
  monthly: boolean;
  /** Archived (jobs.status): its visits and their clock time are left out. */
  archived?: boolean;
}

/** A time clock entry as these sums read it. */
export interface WorkEntry {
  visitId: string | null;
  jobId: string | null;
  userId: string;
  startedAt: string;
  endedAt: string | null;
  category: string;
}

/** Clock kinds that aren't time on a job: a break, and travel between jobs. */
export const NOT_JOB_TIME = ["break", "drive"];

/** The brand clock's kinds: time on a brand's work all day, not on one visit. */
export const BRAND_CLOCK: readonly string[] = ["washing", "lights"];

/** Fewer clocked hours than this and there's no $ per crew-hour: too little time to mean anything. */
export const MIN_CREW_HOURS = 1;

const isJobVisit = (v: Pick<WorkVisit, "kind">) => (v.kind ?? "job") === "job";

/**
 * What one finished visit is worth (see the rules at the top). `jobVisits` is every visit of the
 * visit's job that isn't cancelled, this one included, so the job's total is split over them.
 */
export function visitRevenue(visit: WorkVisit, job: WorkJob | undefined, jobVisits: readonly WorkVisit[]): number {
  if (visit.price != null) return Number(visit.price);
  if (!job) return 0;
  if (job.perVisit) return job.total;
  const month = visit.day?.slice(0, 7);
  const share = jobVisits.filter((v) => v.jobId === job.id && isJobVisit(v) && v.status !== "cancelled" && (!job.monthly || v.day?.slice(0, 7) === month));
  const priced = share.filter((v) => v.price != null).reduce((s, v) => s + Number(v.price), 0);
  const unpriced = share.filter((v) => v.price == null).length || 1;
  return Math.max(0, job.total - priced) / unpriced;
}

/** Hours of one entry, up to `now` while it's running and never more than 16. */
export function entryHours(entry: Pick<WorkEntry, "startedAt" | "endedAt">, now: Date): number {
  const start = Date.parse(entry.startedAt);
  const end = entry.endedAt ? Date.parse(entry.endedAt) : now.getTime();
  if (!(end > start)) return 0;
  return Math.min(end - start, MAX_ENTRY_HOURS * 3_600_000) / 3_600_000;
}

export interface CrewHourDay {
  day: string;
  /** Every finished job visit's worth. */
  revenue: number;
  /** The clocked hours on them. */
  hours: number;
  /** The revenue of the visits with clock time: what the average divides. */
  measured: number;
  /** $ per crew-hour, or null with under MIN_CREW_HOURS of clock time. */
  rate: number | null;
  /** Finished job visits. */
  visits: number;
  /** Finished job visits nobody clocked in to (in the revenue, not in the average). */
  unclocked: number;
}

/** $ per crew-hour from a revenue and hours: null under MIN_CREW_HOURS (none, or too few to mean anything). */
// (A hair under counts: three 20-minute days add up to 0.999… in floating point, and that's an hour.)
export const perHour = (revenue: number, hours: number): number | null => (hours >= MIN_CREW_HOURS - 1e-9 ? revenue / hours : null);

/**
 * Each day of `range`: the finished job visits' revenue, the crew-hours on them and the $ per
 * crew-hour, for the brand. `visits` holds the finished visits and every other visit of their jobs
 * (to split a job's total), `jobs` those jobs, `entries` the clock entries on those visits plus every
 * entry on no visit in the range (the brand clock's, and the older clock's with only the job).
 */
export function crewHourDays(input: {
  visits: readonly WorkVisit[];
  jobs: readonly WorkJob[];
  entries: readonly WorkEntry[];
  range: DayRange;
  brand: BrandChoice;
  timeZone: string;
  now?: Date;
}): CrewHourDay[] {
  const now = input.now ?? new Date();
  const jobs = new Map(input.jobs.map((j) => [j.id, j]));
  const byJob = new Map<string, WorkVisit[]>();
  for (const v of input.visits) if (v.jobId) byJob.set(v.jobId, [...(byJob.get(v.jobId) ?? []), v]);
  // An archived job's visits aren't counted, so the clock time on them (by visit, or by job on the
  // older clock) has no visit to go on and drops out too.
  const archived = (v: WorkVisit) => Boolean(v.jobId && jobs.get(v.jobId)?.archived);
  const done = input.visits.filter(
    (v) => v.status === "completed" && !archived(v) && isJobVisit(v) && v.day !== null && v.day >= input.range.from && v.day <= input.range.to && (input.brand === "both" || v.brand === input.brand),
  );
  const doneIds = new Set(done.map((v) => v.id));
  // An entry with the job but no visit goes on the job's finished visit that day (the first, if two).
  const onJobDay = new Map<string, string>();
  for (const v of [...done].sort((a, b) => a.id.localeCompare(b.id))) if (v.jobId && !onJobDay.has(`${v.jobId}|${v.day}`)) onJobDay.set(`${v.jobId}|${v.day}`, v.id);
  const hours = new Map<string, number>();
  // The brand clock's hours, by "day|brand": set against all that brand's finished visits that day.
  const brandDay = new Map<string, number>();
  for (const e of input.entries) {
    if (NOT_JOB_TIME.includes(e.category)) continue;
    const startDay = localDate(new Date(e.startedAt), input.timeZone);
    if (!e.visitId && BRAND_CLOCK.includes(e.category)) {
      const key = `${startDay}|${e.category}`;
      brandDay.set(key, (brandDay.get(key) ?? 0) + entryHours(e, now));
      continue;
    }
    const visitId = e.visitId ? (doneIds.has(e.visitId) ? e.visitId : null) : e.jobId ? onJobDay.get(`${e.jobId}|${startDay}`) ?? null : null;
    if (!visitId) continue;
    hours.set(visitId, (hours.get(visitId) ?? 0) + entryHours(e, now));
  }
  const days = new Map<string, CrewHourDay>();
  for (let d = input.range.from; d <= input.range.to; d = addDays(d, 1)) days.set(d, { day: d, revenue: 0, hours: 0, measured: 0, rate: null, visits: 0, unclocked: 0 });
  const brandDayUsed = new Set<string>();
  for (const v of done) {
    const day = days.get(v.day!)!;
    const worth = visitRevenue(v, v.jobId ? jobs.get(v.jobId) : undefined, v.jobId ? byJob.get(v.jobId) ?? [v] : [v]);
    const h = hours.get(v.id) ?? 0;
    const key = `${v.day}|${v.brand}`;
    const onBrandClock = (brandDay.get(key) ?? 0) > 0;
    day.visits++;
    day.revenue += worth;
    if (h > 0 || onBrandClock) {
      day.hours += h;
      day.measured += worth;
      // The day's brand-clock hours go in once, with the first of that brand's visits that day.
      if (onBrandClock && !brandDayUsed.has(key)) {
        brandDayUsed.add(key);
        day.hours += brandDay.get(key)!;
      }
    } else day.unclocked++;
  }
  return [...days.values()].map((d) => ({ ...d, rate: perHour(d.measured, d.hours) }));
}

/** The days added up: a week's revenue, hours and $ per crew-hour. */
export function crewHourTotal(days: readonly CrewHourDay[]): Omit<CrewHourDay, "day"> {
  const sum = (k: "revenue" | "hours" | "measured" | "visits" | "unclocked") => days.reduce((s, d) => s + d[k], 0);
  const measured = sum("measured");
  const hours = sum("hours");
  return { revenue: sum("revenue"), hours, measured, rate: perHour(measured, hours), visits: sum("visits"), unclocked: sum("unclocked") };
}

/**
 * This week and last week, for the card: each day of this week, the week so far, last week, and the
 * change in $ per crew-hour (null until both weeks have clock time).
 */
export function crewHourWeeks(input: Omit<Parameters<typeof crewHourDays>[0], "range"> & { today: string }) {
  const week = weekOf(input.today);
  const last = lastWeekOf(input.today);
  const days = crewHourDays({ ...input, range: week });
  const before = crewHourDays({ ...input, range: last });
  const total = crewHourTotal(days);
  const lastTotal = crewHourTotal(before);
  return {
    week,
    days,
    total,
    last: lastTotal,
    change: total.rate !== null && lastTotal.rate !== null ? total.rate - lastTotal.rate : null,
    /** Whether there's any clock time on finished work in these two weeks: until there is, the card explains why it's empty. */
    hasClock: total.hours > 0 || lastTotal.hours > 0,
  };
}

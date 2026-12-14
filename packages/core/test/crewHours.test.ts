/**
 * Revenue per crew-hour (src/crewHours.ts): Monday-to-Sunday weeks in the company's zone, what a
 * finished visit is worth (its own price, a per-visit job, a monthly plan, a one-off job split over
 * its days), the clock's hours on it (breaks and driving left out, a running clock up to now, an
 * entry with only the job), a day and the week, the brand switch, the empty week before anyone
 * clocks in, archived jobs left out, no rate under an hour, and no rounding until the card shows it.
 */
import { describe, expect, it } from "vitest";
import { crewHourDays, crewHourTotal, crewHourWeeks, entryHours, lastWeekOf, MIN_CREW_HOURS, perHour, visitRevenue, weekDays, weekOf, type WorkEntry, type WorkJob, type WorkVisit } from "../src/crewHours";

const TZ = "America/New_York";
// Wednesday, December 2, 2026: the week is Monday Nov 30 to Sunday Dec 6.
const TODAY = "2026-12-02";

const visit = (over: Partial<WorkVisit> & { id: string }): WorkVisit => ({ jobId: "j1", day: TODAY, status: "completed", kind: "job", price: null, brand: "washing", ...over });
const job = (over: Partial<WorkJob> & { id: string }): WorkJob => ({ total: 600, perVisit: false, monthly: false, ...over });
/** An entry from `from` to `to` (local times) on `day`, on a visit. */
const entry = (visitId: string | null, from: string, to: string | null, over: Partial<WorkEntry> = {}, day = TODAY): WorkEntry => ({
  visitId,
  jobId: null,
  userId: "u1",
  startedAt: new Date(`${day}T${from}:00-05:00`).toISOString(),
  endedAt: to ? new Date(`${day}T${to}:00-05:00`).toISOString() : null,
  category: "washing",
  ...over,
});

describe("weeks", () => {
  it("run Monday to Sunday", () => {
    expect(weekOf(TODAY)).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(weekOf("2026-11-30")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    // Sunday is the last day of its week, not the first of the next.
    expect(weekOf("2026-12-06")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(weekOf("2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(lastWeekOf(TODAY)).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(weekDays("2026-11-30")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  });

  it("cross a month and a year", () => {
    expect(weekOf("2027-01-01")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
  });
});

describe("what a finished visit is worth", () => {
  it("is its own price when it has one", () => {
    expect(visitRevenue(visit({ id: "v", price: 275 }), job({ id: "j1" }), [])).toBe(275);
  });

  it("splits a one-off job's total over its visits, after the ones with their own price", () => {
    const visits = [visit({ id: "a" }), visit({ id: "b", day: "2026-12-03" }), visit({ id: "c", price: 100, day: "2026-12-04" }), visit({ id: "x", status: "cancelled" })];
    expect(visitRevenue(visits[0]!, job({ id: "j1", total: 1100 }), visits)).toBe(500);
  });

  it("counts a per-visit job's price for every visit", () => {
    expect(visitRevenue(visit({ id: "a" }), job({ id: "j1", total: 85, perVisit: true }), [visit({ id: "a" }), visit({ id: "b" })])).toBe(85);
  });

  it("splits a monthly plan's price over that month's visits only", () => {
    const visits = [visit({ id: "a", day: "2026-12-02" }), visit({ id: "b", day: "2026-12-16" }), visit({ id: "c", day: "2026-11-18" })];
    expect(visitRevenue(visits[0]!, job({ id: "j1", total: 300, monthly: true }), visits)).toBe(150);
  });

  it("is nothing without a job or a price", () => {
    expect(visitRevenue(visit({ id: "a", jobId: null }), undefined, [])).toBe(0);
  });
});

describe("clock hours", () => {
  it("counts an entry's hours, a running one up to now, and never more than 16", () => {
    expect(entryHours(entry("a", "08:00", "11:30"), new Date())).toBe(3.5);
    expect(entryHours(entry("a", "08:00", null), new Date(`${TODAY}T10:00:00-05:00`))).toBe(2);
    expect(entryHours({ startedAt: "2026-12-01T00:00:00Z", endedAt: "2026-12-02T12:00:00Z" }, new Date())).toBe(16);
    expect(entryHours(entry("a", "10:00", "09:00"), new Date())).toBe(0);
  });
});

describe("a day and the week", () => {
  const jobs = [job({ id: "j1", total: 600 }), job({ id: "j2", total: 900 })];
  const visits = [
    visit({ id: "a" }), // $600, j1's only visit
    visit({ id: "b", jobId: "j2", day: "2026-12-01" }), // $450, half of j2
    visit({ id: "c", jobId: "j2", day: "2026-12-03", status: "scheduled" }), // not done yet: not revenue, but j2 is still split in two
    visit({ id: "d", jobId: null, price: 200, day: "2026-12-01" }), // done, nobody clocked in
  ];
  const entries = [
    entry("a", "08:00", "11:00"), // 3 h
    entry("a", "08:00", "11:00", { userId: "u2" }), // 3 h
    entry("a", "11:00", "11:30", { category: "break" }), // a break isn't job time
    entry(null, "11:30", "12:00", { category: "drive" }), // nor driving
    entry("b", "09:00", "12:00", {}, "2026-12-01"), // 3 h
  ];

  it("adds up each day's revenue, crew-hours and $ per crew-hour", () => {
    const days = crewHourDays({ visits, jobs, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ });
    expect(days).toHaveLength(7);
    expect(days.find((d) => d.day === TODAY)).toEqual({ day: TODAY, revenue: 600, hours: 6, measured: 600, rate: 100, visits: 1, unclocked: 0 });
    // Tuesday: $450 with 3 hours, and $200 nobody clocked in to, in the revenue but not the average.
    expect(days.find((d) => d.day === "2026-12-01")).toEqual({ day: "2026-12-01", revenue: 650, hours: 3, measured: 450, rate: 150, visits: 2, unclocked: 1 });
    expect(days.find((d) => d.day === "2026-12-03")).toMatchObject({ revenue: 0, hours: 0, rate: null, visits: 0 });
  });

  it("adds up the week", () => {
    const total = crewHourTotal(crewHourDays({ visits, jobs, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ }));
    expect(total).toMatchObject({ revenue: 1250, hours: 9, measured: 1050, visits: 3, unclocked: 1 });
    expect(total.rate).toBeCloseTo(116.667, 3);
  });

  it("puts an older-clock entry with only the job on that job's finished visit that day", () => {
    const days = crewHourDays({ visits, jobs, entries: [entry(null, "08:00", "10:00", { jobId: "j1", category: "visit" })], range: weekOf(TODAY), brand: "both", timeZone: TZ });
    expect(days.find((d) => d.day === TODAY)).toMatchObject({ hours: 2, rate: 300 });
    // On another day it's on no finished visit.
    const other = crewHourDays({ visits, jobs, entries: [entry(null, "08:00", "10:00", { jobId: "j1", category: "visit" }, "2026-12-04")], range: weekOf(TODAY), brand: "both", timeZone: TZ });
    expect(crewHourTotal(other).hours).toBe(0);
  });

  it("goes by the brand switch", () => {
    const mixed = [...visits, visit({ id: "l", jobId: "j3", brand: "lights" })];
    const all = [...jobs, job({ id: "j3", total: 1200 })];
    const lightsEntries = [...entries, entry("l", "13:00", "17:00")];
    const lights = crewHourTotal(crewHourDays({ visits: mixed, jobs: all, entries: lightsEntries, range: weekOf(TODAY), brand: "lights", timeZone: TZ }));
    expect(lights).toMatchObject({ revenue: 1200, hours: 4, rate: 300 });
    const washing = crewHourTotal(crewHourDays({ visits: mixed, jobs: all, entries: lightsEntries, range: weekOf(TODAY), brand: "washing", timeZone: TZ }));
    expect(washing).toMatchObject({ revenue: 1250, hours: 9 });
  });

  it("leaves out estimate visits, tasks and visits outside the week", () => {
    const extra = [...visits, visit({ id: "e", jobId: null, kind: "assessment", price: 999 }), visit({ id: "t", jobId: null, kind: "task", price: 50 }), visit({ id: "n", jobId: null, day: "2026-12-07", price: 400 })];
    expect(crewHourTotal(crewHourDays({ visits: extra, jobs, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ })).revenue).toBe(1250);
  });
});

describe("this week against last week", () => {
  it("compares the $ per crew-hour, and says when there's no clock time at all", () => {
    const visits = [visit({ id: "now", price: 600 }), visit({ id: "then", price: 400, day: "2026-11-24" })];
    const entries = [entry("now", "08:00", "12:00"), entry("then", "08:00", "12:00", {}, "2026-11-24")];
    const w = crewHourWeeks({ visits, jobs: [], entries, brand: "both", timeZone: TZ, today: TODAY });
    expect(w.week).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(w.total.rate).toBe(150);
    expect(w.last.rate).toBe(100);
    expect(w.change).toBe(50);
    expect(w.hasClock).toBe(true);

    const empty = crewHourWeeks({ visits, jobs: [], entries: [], brand: "both", timeZone: TZ, today: TODAY });
    expect(empty.hasClock).toBe(false);
    expect(empty.total).toMatchObject({ revenue: 600, hours: 0, rate: null, unclocked: 1 });
    expect(empty.change).toBeNull();
  });

  it("has nothing to divide by with no hours, or too few to mean anything", () => {
    expect(MIN_CREW_HOURS).toBe(1);
    expect(perHour(500, 0)).toBeNull();
    expect(perHour(500, 0.5)).toBeNull();
    expect(perHour(500, 1)).toBe(500);
    expect(perHour(500, 4)).toBe(125);
  });

  it("gives no rate for a week with under an hour on the clock, but still adds up its hours", () => {
    // $500 with 10 minutes on the clock would be $3,000 an hour.
    const w = crewHourWeeks({ visits: [visit({ id: "now", price: 500 })], jobs: [], entries: [entry("now", "08:00", "08:10")], brand: "both", timeZone: TZ, today: TODAY });
    expect(w.total.rate).toBeNull();
    expect(w.total.hours).toBeCloseTo(1 / 6, 6);
    expect(w.hasClock).toBe(true);
    expect(w.change).toBeNull();
  });
});

describe("the brand clock (washing or lights all day, on no visit)", () => {
  // Three $500 washing jobs in one day. The brand clock runs 8:00 to 17:00 and only remembers job A.
  const jobs = [job({ id: "A", total: 500 }), job({ id: "B", total: 500 }), job({ id: "C", total: 500 })];
  const day = [visit({ id: "a", jobId: "A" }), visit({ id: "b", jobId: "B" }), visit({ id: "c", jobId: "C" })];
  const allDay = (over: Partial<WorkEntry> = {}) => entry(null, "08:00", "17:00", { jobId: "A", ...over });

  it("sets the day's brand hours against all that brand's finished visits that day", () => {
    const d = crewHourDays({ visits: day, jobs, entries: [allDay(), allDay({ userId: "u2" })], range: weekOf(TODAY), brand: "both", timeZone: TZ }).find((x) => x.day === TODAY);
    expect(d).toMatchObject({ day: TODAY, revenue: 1500, hours: 18, measured: 1500, visits: 3, unclocked: 0 });
    expect(d?.rate).toBeCloseTo(83.333, 3);
  });

  it("still counts when the first job of the day isn't marked done", () => {
    const visits = [visit({ id: "a", jobId: "A", status: "in_progress" }), ...day.slice(1)];
    const d = crewHourDays({ visits, jobs, entries: [allDay()], range: weekOf(TODAY), brand: "both", timeZone: TZ }).find((x) => x.day === TODAY);
    expect(d).toMatchObject({ revenue: 1000, hours: 9, unclocked: 0 });
    expect(d?.rate).toBeCloseTo(111.111, 3);
  });

  it("goes with its own brand only, and not on a day with nothing of that brand finished", () => {
    const visits = [...day, visit({ id: "l", jobId: "L", brand: "lights" })];
    const all = [...jobs, job({ id: "L", total: 900 })];
    const entries = [allDay(), entry(null, "13:00", "16:00", { category: "lights", jobId: "L" })];
    const both = crewHourDays({ visits, jobs: all, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ }).find((x) => x.day === TODAY);
    expect(both).toMatchObject({ revenue: 2400, hours: 12, rate: 200 });
    const lights = crewHourTotal(crewHourDays({ visits, jobs: all, entries, range: weekOf(TODAY), brand: "lights", timeZone: TZ }));
    expect(lights).toMatchObject({ revenue: 900, hours: 3, rate: 300 });
    // Washing time on Friday, when no washing visit was finished: no revenue to set it against.
    const friday = crewHourTotal(crewHourDays({ visits: day, jobs, entries: [entry(null, "08:00", "12:00", {}, "2026-12-04")], range: weekOf(TODAY), brand: "both", timeZone: TZ }));
    expect(friday.hours).toBe(0);
  });

  it("adds to a visit's own clock time without counting the visit twice", () => {
    const entries = [allDay(), entry("a", "08:00", "10:00", { category: "visit", userId: "sub" })];
    const d = crewHourDays({ visits: day, jobs, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ }).find((x) => x.day === TODAY);
    expect(d).toMatchObject({ revenue: 1500, measured: 1500, hours: 11, visits: 3 });
  });
});

describe("archived jobs", () => {
  const jobs = [job({ id: "live", total: 600 }), job({ id: "gone", total: 900, archived: true })];
  const visits = [visit({ id: "a", jobId: "live" }), visit({ id: "x", jobId: "gone" }), visit({ id: "y", jobId: "gone", price: 300, day: "2026-12-01" })];

  it("leave out their visits and the clock time on them", () => {
    const entries = [
      entry("a", "08:00", "11:00"), // 3 h on the live job
      entry("x", "12:00", "16:00"), // on the archived job's visit
      entry(null, "08:00", "10:00", { jobId: "gone", category: "visit" }, "2026-12-01"), // older clock, archived job only
    ];
    const total = crewHourTotal(crewHourDays({ visits, jobs, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ }));
    expect(total).toEqual({ revenue: 600, hours: 3, measured: 600, rate: 200, visits: 1, unclocked: 0 });
  });

  it("don't take a brand clock's day with them when the day had other finished work", () => {
    // The brand clock only remembers the day's first job, here the archived one; the live job is still measured.
    const entries = [entry(null, "08:00", "14:00", { jobId: "gone" })];
    const d = crewHourDays({ visits, jobs, entries, range: weekOf(TODAY), brand: "both", timeZone: TZ }).find((x) => x.day === TODAY);
    expect(d).toMatchObject({ revenue: 600, hours: 6, rate: 100, visits: 1 });
  });
});

describe("rounding", () => {
  it("is left to the card, so the week's hours and rate are the real ones, not sums of rounded days", () => {
    // 20 minutes on each of three days: 1 hour, not 0.33 × 3 = 0.99 (which would be under an hour and show no rate).
    const days = ["2026-11-30", "2026-12-01", "2026-12-02"];
    const visits = days.map((day, i) => visit({ id: `v${i}`, jobId: null, price: 100, day }));
    const entries = days.map((day, i) => entry(`v${i}`, "08:00", "08:20", {}, day));
    const total = crewHourTotal(crewHourDays({ visits, jobs: [], entries, range: weekOf(TODAY), brand: "both", timeZone: TZ }));
    expect(total.hours).toBeCloseTo(1, 9);
    expect(total.rate).toBeCloseTo(300, 6);
  });

  it("splits a job's total without rounding each share", () => {
    const visits = [visit({ id: "a" }), visit({ id: "b" }), visit({ id: "c" })];
    expect(visitRevenue(visits[0]!, job({ id: "j1", total: 1000 }), visits)).toBeCloseTo(333.3333, 4);
  });
});

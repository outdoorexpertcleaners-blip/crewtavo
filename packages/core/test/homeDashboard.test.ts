/**
 * The owner's daily-glance home page's sums (src/homeDashboard.ts): pace against the month's goal,
 * close rate, average ticket, cost per customer, follow-up groups, money owed, today's schedule a
 * crew at a time with the calendar's estimates, the Accepted card's quotes, the brand switch, and the
 * saved layout.
 */
import { describe, expect, it } from "vitest";
import {
  acceptedNext,
  appAccepted,
  acceptedQuotes,
  acceptedWhen,
  addMonths,
  averageTicket,
  bookedValue,
  brandOfWords,
  calendarOn,
  change,
  closeRate,
  costPerCustomer,
  crewsOut,
  dayCounts,
  daysInMonth,
  daysLate,
  DEFAULT_LAYOUT,
  depositState,
  estimatesToSend,
  followUpRange,
  followUps,
  followUpSince,
  goalFor,
  groupSchedule,
  inBrand,
  isAppAccepted,
  isImportedQuote,
  leadsOn,
  moneyOwed,
  monthPace,
  moveCard,
  neverPriced,
  newCustomers,
  notContacted,
  readLayout,
  saleQuotes,
  sentOn,
  sold,
  spendFor,
  toggleCard,
  tomorrowCounts,
  visitState,
  waitText,
  windows,
  wonOn,
  type AcceptedQuote,
  type CalendarItem,
  type FollowUpQuote,
  type Lead,
  type OwedInvoice,
  type SaleQuote,
  type ScheduleVisit,
} from "../src/homeDashboard";

const NY = "America/New_York";
/** Noon in New York on a day. */
const at = (day: string, time = "12:00") => new Date(`${day}T${time}:00-05:00`).toISOString();

let n = 0;
const quote = (over: Partial<SaleQuote>): SaleQuote => ({ id: `q${++n}`, clientId: `c${n}`, status: "sent", value: 100, brand: "washing", createdAt: at("2026-11-01"), ...over });

describe("the brand switch", () => {
  it("shows everything under Both and only the brand's own under one brand", () => {
    expect(inBrand("washing", "both")).toBe(true);
    expect(inBrand("lights", "both")).toBe(true);
    expect(inBrand(null, "both")).toBe(true);
    expect(inBrand("lights", "lights")).toBe(true);
    expect(inBrand("washing", "lights")).toBe(false);
    expect(inBrand(null, "washing")).toBe(false);
  });

  it("reads a brand from words: lights for a lighting job, else washing", () => {
    expect(brandOfWords("Roofline lights install")).toBe("lights");
    expect(brandOfWords("House Washing", null)).toBe("washing");
    expect(brandOfWords()).toBe("washing");
  });
});

describe("days and months", () => {
  it("counts a month's days and steps months", () => {
    expect(daysInMonth("2026-02-10")).toBe(28);
    expect(daysInMonth("2028-02-10")).toBe(29);
    expect(daysInMonth("2026-12-01")).toBe(31);
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-01");
    expect(addMonths("2026-01-31", -1)).toBe("2025-12-01");
  });

  it("compares month to date with the same days of last month and last year, the last 30 days with the 30 before", () => {
    const w = windows("2026-03-31");
    expect(w.month).toEqual({ from: "2026-03-01", to: "2026-03-31" });
    // February has no 31st: it stops at its last day.
    expect(w.lastMonthSoFar).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(w.lastMonth).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(w.lastYearSoFar).toEqual({ from: "2025-03-01", to: "2025-03-31" });
    expect(w.last30).toEqual({ from: "2026-03-02", to: "2026-03-31" });
    expect(w.prior30).toEqual({ from: "2026-01-31", to: "2026-03-01" });
  });
});

describe("sales, as the sales board counts them", () => {
  it("leaves out Customer Factor's estimates from June 1, 2026 on (GoHighLevel's deals are those sales) and archived quotes", () => {
    const rows = [
      quote({ sourceId: "cf:est:C1:2026-07-01", status: "approved", sentAt: at("2026-07-01") }),
      quote({ sourceId: "cf:est:C1:2026-05-01", status: "approved", sentAt: at("2026-05-01") }),
      quote({ sourceId: "ghl:deal:abc", status: "approved", sentAt: at("2026-07-01") }),
      quote({ status: "archived" }),
      quote({ status: "draft" }),
    ];
    expect(saleQuotes(rows, NY).map((q) => q.sourceId ?? q.status)).toEqual(["cf:est:C1:2026-05-01", "ghl:deal:abc", "draft"]);
  });

  it("dates a win the board's way (approved, else converted, else sent, else started) on the company's day", () => {
    expect(wonOn(quote({ status: "approved", approvedAt: "2026-11-03T03:00:00Z", sentAt: at("2026-10-01") }), NY)).toBe("2026-11-02");
    expect(wonOn(quote({ status: "converted", convertedAt: at("2026-11-05") }), NY)).toBe("2026-11-05");
    expect(wonOn(quote({ status: "converted", sentAt: at("2026-11-04") }), NY)).toBe("2026-11-04");
    expect(wonOn(quote({ status: "sent" }), NY)).toBeNull();
    expect(sentOn(quote({ status: "draft" }), NY)).toBeNull();
    expect(sentOn(quote({ status: "lost", sentAt: at("2026-11-07") }), NY)).toBe("2026-11-07");
  });

  it("adds up what was sold in a range, for a brand", () => {
    const rows = [
      quote({ status: "approved", value: 1000, approvedAt: at("2026-12-01") }),
      quote({ status: "converted", value: 500, brand: "lights", approvedAt: at("2026-12-02") }),
      quote({ status: "approved", value: 300, approvedAt: at("2026-11-30") }),
      quote({ status: "sent", value: 999, sentAt: at("2026-12-01") }),
    ];
    const range = { from: "2026-12-01", to: "2026-12-31" };
    expect(sold(rows, range, NY, "both")).toEqual({ count: 2, value: 1500 });
    expect(sold(rows, range, NY, "lights")).toEqual({ count: 1, value: 500 });
    expect(averageTicket(rows, range, NY, "both").average).toBe(750);
    expect(averageTicket(rows, { from: "2027-01-01", to: "2027-01-31" }, NY, "both").average).toBeNull();
  });

  it("works out the close rate from the quotes sent in the window, by how they stand now", () => {
    const range = { from: "2026-11-02", to: "2026-12-01" };
    const rows = [
      quote({ status: "approved", sentAt: at("2026-11-10"), approvedAt: at("2026-11-12") }),
      quote({ status: "converted", sentAt: at("2026-11-20") }),
      quote({ status: "lost", sentAt: at("2026-11-15") }),
      quote({ status: "sent", sentAt: at("2026-11-25") }),
      // Sent before the window though won in it: not part of this window's close rate.
      quote({ status: "approved", sentAt: at("2026-10-01"), approvedAt: at("2026-11-12") }),
      quote({ status: "draft" }),
      quote({ status: "sent", brand: "lights", sentAt: at("2026-11-25") }),
    ];
    expect(closeRate(rows, range, NY, "washing")).toEqual({ sent: 4, won: 2, lost: 1, open: 1, rate: 0.5 });
    expect(closeRate(rows, range, NY, "both").rate).toBe(0.4);
    expect(closeRate([], range, NY, "both").rate).toBeNull();
  });

  it("counts new customers by their first-ever win, and divides ad spend by them", () => {
    const rows = [
      quote({ clientId: "ann", status: "approved", approvedAt: at("2026-12-01") }),
      quote({ clientId: "ann", status: "approved", approvedAt: at("2026-12-01"), brand: "lights" }),
      quote({ clientId: "bob", status: "approved", approvedAt: at("2025-06-01") }),
      quote({ clientId: "bob", status: "approved", approvedAt: at("2026-12-02") }),
      quote({ clientId: "cy", status: "converted", brand: "lights", approvedAt: at("2026-12-03") }),
      quote({ clientId: null, status: "approved", approvedAt: at("2026-12-03") }),
    ];
    const month = { from: "2026-12-01", to: "2026-12-31" };
    expect(newCustomers(rows, month, NY, "both")).toBe(2);
    expect(newCustomers(rows, month, NY, "lights")).toBe(1);
    // Ann had a Customer Factor job before her first win here: she was a customer already.
    expect(newCustomers(rows, month, NY, "both", new Map([["ann", "2024-05-01"], ["cy", "2026-12-20"]]))).toBe(1);
    expect(costPerCustomer(500, 2)).toBe(250);
    expect(costPerCustomer(null, 2)).toBeNull();
    expect(costPerCustomer(500, 0)).toBeNull();
  });

  it("says how a figure changed against an earlier one", () => {
    expect(change(150, 100)).toEqual({ direction: "up", by: 50, share: 0.5 });
    expect(change(50, 100)).toEqual({ direction: "down", by: -50, share: -0.5 });
    expect(change(10, 0)).toEqual({ direction: "up", by: 10, share: null });
    expect(change(5, 5)?.direction).toBe("same");
    expect(change(null, 5)).toBeNull();
  });
});

describe("the month's goal", () => {
  it("is on pace when sales reach an even share of the goal by today", () => {
    const p = monthPace({ sold: 12_000, goal: 30_000, today: "2026-11-10" });
    expect(p.expected).toBe(10_000);
    expect(p.onPace).toBe(true);
    expect(p.toGo).toBe(18_000);
    expect(p.share).toBe(0.4);
  });

  it("says how far behind it is, for day N", () => {
    const p = monthPace({ sold: 4_000, goal: 31_000, today: "2026-12-10" });
    expect(p.day).toBe(10);
    expect(p.expected).toBe(10_000);
    expect(p.onPace).toBe(false);
    expect(p.behindBy).toBe(6_000);
  });

  it("has nothing to pace against with no goal", () => {
    const p = monthPace({ sold: 500, goal: null, today: "2026-12-10" });
    expect(p.goal).toBeNull();
    expect(p.onPace).toBeNull();
    expect(monthPace({ sold: 500, goal: 0, today: "2026-12-10" }).goal).toBeNull();
  });

  it("reads a month's goal and spend per brand, both brands added", () => {
    const goals = [
      { month: "2026-12-01", brand: "lights", amount: 40_000 },
      { month: "2026-12-01", brand: "washing", amount: 5_000 },
      { month: "2027-01-01", brand: "washing", amount: 8_000 },
    ];
    expect(goalFor(goals, "2026-12-01", "lights")).toBe(40_000);
    expect(goalFor(goals, "2026-12-01", "both")).toBe(45_000);
    expect(goalFor(goals, "2027-01-01", "lights")).toBeNull();
    const spend = [
      { month: "2026-12-01", brand: "lights", amount: 300 },
      { month: "2026-12-01", brand: "lights", amount: 50.5 },
      { month: "2026-12-01", brand: "washing", amount: 100 },
    ];
    expect(spendFor(spend, "2026-12-01", "lights")).toBe(350.5);
    expect(spendFor(spend, "2026-12-01", "both")).toBe(450.5);
    expect(spendFor(spend, "2026-11-01", "both")).toBeNull();
  });
});

describe("follow-ups", () => {
  it("groups quotes by days open: 3 to 6, 7 to 29, 30 and up, and none under 3", () => {
    expect(followUpRange(2)).toBeNull();
    expect(followUpRange(3)).toBe("3");
    expect(followUpRange(6)).toBe("3");
    expect(followUpRange(7)).toBe("7");
    expect(followUpRange(29)).toBe("7");
    expect(followUpRange(30)).toBe("30");
    expect(followUpRange(400)).toBe("30");
  });

  it("chases only quotes sent since June 1, 2026, and never more than a year back", () => {
    expect(followUpSince("2026-12-01")).toBe("2026-06-01");
    expect(followUpSince("2028-03-15")).toBe("2027-03-16");
  });

  it("counts each group, lists the biggest first, and totals everything still open", () => {
    const fq = (over: Partial<FollowUpQuote>): FollowUpQuote => ({ ...quote({}), client: "Client", source: null, deal: false, ...over });
    const rows = [
      fq({ value: 200, sentAt: at("2026-11-27") }), // 4 days
      fq({ value: 900, sentAt: at("2026-11-26") }), // 5 days
      fq({ value: 300, sentAt: at("2026-11-20"), status: "changes_requested" }), // 11 days
      fq({ value: 5000, sentAt: at("2026-01-01") }), // old
      fq({ value: 50, sentAt: at("2026-11-30") }), // 1 day: open, not chased yet
      fq({ value: 70, sentAt: at("2026-11-20"), status: "approved" }),
      fq({ value: 80, sentAt: at("2026-11-20"), brand: "lights" }),
    ];
    const f = followUps(rows, "2026-12-01", NY, "washing", 8);
    expect(f["3"].count).toBe(2);
    expect(f["3"].value).toBe(1100);
    expect(f["3"].rows.map((r) => r.value)).toEqual([900, 200]);
    expect(f["3"].rows[0]!.days).toBe(5);
    expect(f["7"].count).toBe(1);
    // The January quote was sent before June 1, 2026: old Customer Factor history, not a follow-up.
    expect(f["30"].count).toBe(0);
    expect(f.open).toEqual({ count: 4, value: 1450 });
    expect(followUps([...rows, fq({ value: 400, sentAt: at("2026-07-01") })], "2026-12-01", NY, "washing")["30"]).toMatchObject({ count: 1, value: 400 });
    expect(followUps(rows, "2026-12-01", NY, "washing", 8, "2025-01-01")["30"].count).toBe(1);
    expect(followUps(rows, "2026-12-01", NY, "both", 1)["7"]).toMatchObject({ count: 2, value: 380 });
    expect(followUps(rows, "2026-12-01", NY, "both", 1)["7"].rows).toHaveLength(1);
  });
});

describe("leads", () => {
  const now = new Date(at("2026-12-01", "10:00"));
  const lead = (over: Partial<Lead>): Lead => ({ id: `l${++n}`, clientId: `c${n}`, createdAt: at("2026-12-01", "09:00"), status: "new", stage: "inbound", brand: "washing", quoted: false, ...over });

  it("counts the leads that came in today, on the company's day", () => {
    const rows = [lead({}), lead({ createdAt: "2026-12-01T04:30:00Z" }), lead({ brand: "lights" })];
    expect(leadsOn(rows, "2026-12-01", NY, "both")).toBe(2);
    expect(leadsOn(rows, "2026-11-30", NY, "both")).toBe(1);
    expect(leadsOn(rows, "2026-12-01", NY, "lights")).toBe(1);
  });

  it("finds leads nobody has reached out to since they came in, and how long the longest has waited", () => {
    const rows = [
      lead({ clientId: "ann", createdAt: at("2026-12-01", "09:50") }), // 10 minutes, nothing sent
      lead({ clientId: "bob", createdAt: at("2026-12-01", "09:00") }), // texted at 9:05
      lead({ clientId: "cy", createdAt: at("2026-12-01", "08:00") }), // texted yesterday only
      lead({ clientId: "dee", stage: "reached_out" }),
      lead({ clientId: "ed", status: "assessment_scheduled" }),
      lead({ clientId: "fay", createdAt: at("2026-10-01") }), // too old to chase here
    ];
    const contacts = new Map([
      ["bob", [at("2026-12-01", "09:05")]],
      ["cy", [at("2026-11-30")]],
    ]);
    expect(notContacted(rows, contacts, now, "both")).toEqual({ count: 2, longestMin: 120, late: true });
    expect(notContacted(rows.slice(0, 1), contacts, now, "both")).toEqual({ count: 1, longestMin: 10, late: false });
    expect(notContacted([], contacts, now, "both")).toEqual({ count: 0, longestMin: null, late: false });
    expect(waitText(10)).toBe("10 min");
    expect(waitText(125)).toBe("2 h 5 min");
    expect(waitText(3 * 1440)).toBe("3 days");
  });

  it("counts estimates to send (priced leads waiting and drafts) and leads never priced", () => {
    const rows = [
      lead({ status: "assessment_complete" }),
      lead({ status: "assessment_complete", quoted: true }),
      lead({ stage: "remote_quote" }),
      lead({ stage: "inbound" }),
      lead({ stage: "remote_quote", brand: "lights" }),
    ];
    expect(estimatesToSend(rows, 2, "washing")).toBe(4);
    expect(estimatesToSend(rows, 0, "lights")).toBe(1);
    expect(neverPriced(rows, "both")).toBe(4);
  });
});

describe("money owed", () => {
  const inv = (over: Partial<OwedInvoice>): OwedInvoice => ({ id: `i${++n}`, number: n, kind: "standard", client: "Client", dueOn: "2026-12-10", balance: 100, brand: "washing", ...over });

  it("counts days late from the due date", () => {
    expect(daysLate("2026-11-21", "2026-12-01")).toBe(10);
    expect(daysLate("2026-12-05", "2026-12-01")).toBe(0);
    expect(daysLate(null, "2026-12-01")).toBe(0);
  });

  it("adds up what's owed, the part past due and the deposits, most overdue first", () => {
    const rows = [
      inv({ balance: 400, dueOn: "2026-11-01" }),
      inv({ balance: 250, dueOn: "2026-11-25", kind: "deposit" }),
      inv({ balance: 1000 }),
      inv({ balance: 0, dueOn: "2026-10-01" }),
      inv({ balance: 75, dueOn: "2026-11-30", brand: "lights", kind: "deposit" }),
    ];
    const owed = moneyOwed(rows, "2026-12-01", "both", 3);
    expect(owed.total).toBe(1725);
    expect(owed.count).toBe(4);
    expect(owed.pastDue).toEqual({ count: 3, total: 725 });
    expect(owed.deposits).toEqual({ count: 2, total: 325 });
    expect(owed.rows.map((r) => [r.balance, r.daysLate])).toEqual([[400, 30], [250, 6], [75, 1]]);
    expect(moneyOwed(rows, "2026-12-01", "lights").total).toBe(75);
    expect(moneyOwed([], "2026-12-01", "both")).toMatchObject({ total: 0, count: 0, rows: [] });
  });
});

describe("today's schedule", () => {
  const day = "2026-12-01";
  const now = new Date(at(day, "11:00"));
  const visit = (over: Partial<ScheduleVisit>): ScheduleVisit => ({
    id: `v${++n}`, title: "House wash", client: "Client", town: "Milton", day, startsAt: at(day, "13:00"), endsAt: at(day, "15:00"),
    status: "scheduled", crewId: null, crewName: null, crewColor: null, people: [], clockedIn: false, brand: "washing", ...over,
  });
  const event = (over: Partial<CalendarItem>): CalendarItem => ({
    id: `e${++n}`, title: "Estimate: Jane Doe", startsAt: at(day, "10:00"), endsAt: at(day, "10:30"), allDay: false, startsOn: day, endsOn: day, location: null, url: null, calendar: "Estimates", color: null, ...over,
  });

  it("says how a visit stands from its status, clock-ins and time", () => {
    expect(visitState(visit({ status: "completed" }), now)).toBe("done");
    expect(visitState(visit({ status: "in_progress" }), now)).toBe("started");
    expect(visitState(visit({ clockedIn: true }), now)).toBe("started");
    expect(visitState(visit({ status: "en_route" }), now)).toBe("on_the_way");
    expect(visitState(visit({ startsAt: at(day, "09:00") }), now)).toBe("late");
    expect(visitState(visit({}), now)).toBe("scheduled");
    expect(visitState(visit({ startsAt: null }), now)).toBe("scheduled");
  });

  it("groups visits by crew, then by the people listed, then Unassigned, each in time order, with the calendar's estimates last", () => {
    const rows = [
      visit({ id: "b2", crewId: "blue", crewName: "Blue crew", startsAt: at(day, "13:00") }),
      visit({ id: "b1", crewId: "blue", crewName: "Blue crew", startsAt: at(day, "08:00") }),
      visit({ id: "r1", crewId: "red", crewName: "Red crew", startsAt: at(day, "07:00") }),
      visit({ id: "p1", people: [{ id: "u2", name: "Jose Ruiz" }, { id: "u1", name: "Mike Lee" }] }),
      visit({ id: "u1", startsAt: null }),
      visit({ id: "x", status: "cancelled", crewId: "blue", crewName: "Blue crew" }),
      visit({ id: "t", day: "2026-12-02" }),
      visit({ id: "l", brand: "lights", crewId: "red", crewName: "Red crew" }),
    ];
    const events = [event({ id: "e1", startsAt: at(day, "15:00") }), event({ id: "e0", allDay: true, startsAt: null, endsAt: null }), event({ id: "e2", startsOn: "2026-12-02", endsOn: "2026-12-02" })];
    const groups = groupSchedule(rows, events, day, "washing");
    expect(groups.map((g) => [g.name, g.visits.map((v) => v.id)])).toEqual([
      ["Red crew", ["r1"]],
      ["Blue crew", ["b1", "b2"]],
      ["Jose & Mike", ["p1"]],
      ["Unassigned", ["u1"]],
      ["Estimates (Google Calendar)", []],
    ]);
    expect(groups.at(-1)!.events.map((e) => e.id)).toEqual(["e0", "e1"]);
    expect(groupSchedule(rows, events, day, "both").find((g) => g.key === "crew:red")!.visits.map((v) => v.id)).toEqual(["r1", "l"]);
    expect(groupSchedule([], [], day, "both")).toEqual([]);
  });

  it("files a calendar event under lights only when it says so", () => {
    const events = [event({ id: "w" }), event({ id: "c", title: "Christmas lights estimate" })];
    expect(calendarOn(events, day, "lights").map((e) => e.id)).toEqual(["c"]);
    expect(calendarOn(events, day, "washing").map((e) => e.id)).toEqual(["w"]);
  });

  it("counts tomorrow's jobs and estimates, and the crews out today", () => {
    const rows = [visit({ day: "2026-12-02" }), visit({ day: "2026-12-02", status: "cancelled" }), visit({ crewId: "a", crewName: "A", status: "in_progress" }), visit({ crewId: "b", crewName: "B" })];
    expect(tomorrowCounts(rows, [event({ startsOn: "2026-12-02", endsOn: "2026-12-02" })], "2026-12-02", "both")).toEqual({ jobs: 1, estimates: 1 });
    expect(crewsOut(groupSchedule(rows, [], day, "both"), now)).toBe(1);
  });

  it("counts only jobs as jobs, the app's estimate visits with the calendar's as estimates, and not tasks or team events", () => {
    const rows = [
      visit({}),
      visit({ kind: "job" }),
      visit({ kind: "assessment" }),
      visit({ kind: "task" }),
      visit({ kind: "event" }),
      visit({ kind: "assessment", status: "cancelled" }),
    ];
    expect(dayCounts(rows, [event({})], day, "both")).toEqual({ jobs: 2, estimates: 2 });
    expect(crewsOut(groupSchedule([visit({ kind: "task", crewId: "a", crewName: "A", status: "in_progress" })], [], day, "both"), now)).toBe(0);
    expect(bookedValue([{ ...visit({ kind: "assessment" }), price: 100 }, { ...visit({}), price: 50 }], { from: day, to: day }, "both")).toEqual({ count: 1, value: 50 });
  });

  it("puts a crew's own calendar in that crew's column, not under Estimates, and doesn't count it as an estimate", () => {
    const groups = groupSchedule(
      [visit({ id: "a", crewId: "blue", crewName: "Blue crew", startsAt: at(day, "13:00") })],
      [event({ id: "own", crewId: "blue", crewName: "Blue crew", startsAt: at(day, "08:00") }), event({ id: "red", crewId: "red", crewName: "Red crew" }), event({ id: "est" })],
      day,
      "both",
    );
    expect(groups.map((g) => [g.name, g.visits.map((v) => v.id), g.events.map((e) => e.id)])).toEqual([
      ["Blue crew", ["a"], ["own"]],
      ["Red crew", [], ["red"]],
      ["Estimates (Google Calendar)", [], ["est"]],
    ]);
    expect(dayCounts([], [event({ crewId: "blue" }), event({})], day, "both").estimates).toBe(1);
  });

  it("adds up booked work: a visit's own price, else its job's total once", () => {
    const rows = [
      { ...visit({ jobId: "j1", value: 1200 }), price: null },
      { ...visit({ jobId: "j1", value: 1200, day: "2026-12-05" }), price: null },
      { ...visit({ jobId: "j2", value: 999 }), price: 150 },
      { ...visit({ jobId: "j3", value: 500, day: "2026-12-30" }), price: null },
      { ...visit({ jobId: "j4", value: 700, status: "completed" }), price: null },
    ];
    expect(bookedValue(rows, { from: day, to: "2026-12-14" }, "both")).toEqual({ count: 3, value: 1350 });
  });
});

describe("the saved layout", () => {
  it("starts with every card shown in the usual order", () => {
    expect(readLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(readLayout({ order: "nonsense" })).toEqual(DEFAULT_LAYOUT);
  });

  it("drops cards the app no longer has and puts new ones back where they belong", () => {
    const saved = { order: ["owed", "gone", "today", "owed"], hidden: ["kpis", "gone"] };
    const layout = readLayout(saved);
    expect(layout.order).toEqual(["owed", "attention", "today", "accepted", "schedule", "kpis", "month", "crewhours", "reviews", "followups"]);
    expect(layout.hidden).toEqual(["kpis"]);
  });

  it("adds the crew-hour and reviews cards to a layout saved before they existed, after This month", () => {
    const layout = readLayout({ order: ["today", "schedule", "kpis", "month", "followups", "owed", "attention"], hidden: ["owed"] });
    expect(layout.order).toEqual(["today", "accepted", "schedule", "kpis", "month", "crewhours", "reviews", "followups", "owed", "attention"]);
    expect(layout.hidden).toEqual(["owed"]);
  });

  it("adds the Accepted card, shown, right after Today to a layout saved before it existed", () => {
    expect(DEFAULT_LAYOUT.order.slice(0, 3)).toEqual(["today", "accepted", "schedule"]);
    const layout = readLayout({ order: ["schedule", "today", "kpis", "month", "crewhours", "reviews", "followups", "owed", "attention"], hidden: ["kpis"] });
    expect(layout.order.slice(0, 3)).toEqual(["schedule", "today", "accepted"]);
    expect(layout.hidden).toEqual(["kpis"]);
  });

  it("moves and hides cards", () => {
    const moved = moveCard(DEFAULT_LAYOUT, "owed", 0);
    expect(moved.order.slice(0, 2)).toEqual(["owed", "today"]);
    expect(moveCard(DEFAULT_LAYOUT, "today", 99).order.at(-1)).toBe("today");
    const hidden = toggleCard(DEFAULT_LAYOUT, "kpis");
    expect(hidden.hidden).toEqual(["kpis"]);
    expect(toggleCard(hidden, "kpis").hidden).toEqual([]);
  });
});

describe("accepted quotes", () => {
  const accepted = (over: Partial<AcceptedQuote>): AcceptedQuote => ({
    id: `a${++n}`, number: n, title: "House wash", client: "Jane Doe", clientId: `c${n}`, value: 450, brand: "washing", status: "approved",
    acceptedAt: at("2026-12-10"), sourceId: null, signedInApp: true, changeOrder: false, job: null, deposit: "none", ...over,
  });

  it("asks for a job for an approved quote, and a visit for a job that has none booked", () => {
    expect(acceptedNext(accepted({}))).toBe("convert");
    const job = { id: "j1", number: 7, open: true, scheduled: false };
    expect(acceptedNext(accepted({ status: "converted", job }))).toBe("schedule");
    expect(acceptedNext(accepted({ status: "converted", job: { ...job, scheduled: true } }))).toBeNull();
    // A job that's done or archived has nothing left to book.
    expect(acceptedNext(accepted({ status: "converted", job: { ...job, open: false } }))).toBeNull();
    expect(acceptedNext(accepted({ status: "converted", job: null }))).toBeNull();
    expect(acceptedNext(accepted({ status: "sent" }))).toBeNull();
    // A change order joins a job that's already there.
    expect(acceptedNext(accepted({ changeOrder: true }))).toBeNull();
  });

  it("leaves out the estimates brought in from Customer Factor and GoHighLevel, unless approved in the app since", () => {
    expect(isImportedQuote("cf:est:C12:2026-03-01")).toBe(true);
    expect(isImportedQuote("ghl:deal:abc")).toBe(true);
    expect(isImportedQuote(null)).toBe(false);
    expect(isImportedQuote("jobber:q1")).toBe(false);
    expect(acceptedNext(accepted({ sourceId: "cf:est:C12:2026-03-01", signedInApp: false }))).toBeNull();
    expect(acceptedNext(accepted({ sourceId: "ghl:deal:abc", signedInApp: false }))).toBeNull();
    expect(acceptedNext(accepted({ sourceId: "cf:est:C12:2026-03-01", signedInApp: true }))).toBe("convert");
    // The app's own quotes count however they were approved.
    expect(acceptedNext(accepted({ signedInApp: false }))).toBe("convert");
  });

  it("drops imported quotes the database filter lets through, keeping the app's own and those approved in the app", () => {
    // As if ACCEPTED_FILTER misbehaved and sent back the whole import with the app's own quotes.
    const rows = [
      accepted({ id: "app", acceptedAt: at("2026-12-01") }),
      accepted({ id: "app-unsigned", signedInApp: false }),
      accepted({ id: "other-import", sourceId: "jobber:q1", signedInApp: false }),
      accepted({ id: "cf-approved-here", sourceId: "cf:est:C9:2026-11-01", signedInApp: true, acceptedAt: at("2026-12-02") }),
      ...Array.from({ length: 50 }, (_, i) => accepted({ id: `cf${i}`, sourceId: `cf:est:C${i}:2025-05-01`, signedInApp: false, acceptedAt: at("2026-12-13") })),
      accepted({ id: "cf-job", sourceId: "cf:est:C77:2025-06-01", signedInApp: false, status: "converted", job: { id: "j", number: 1, open: true, scheduled: false } }),
      accepted({ id: "ghl", sourceId: "ghl:deal:abc", signedInApp: false, acceptedAt: at("2026-12-13") }),
    ];
    expect(isAppAccepted({ sourceId: "cf:est:C1:2025-05-01", signedInApp: false })).toBe(false);
    expect(isAppAccepted({ sourceId: "ghl:deal:abc", signedInApp: false })).toBe(false);
    expect(isAppAccepted({ sourceId: "cf:est:C1:2025-05-01", signedInApp: true })).toBe(true);
    expect(isAppAccepted({ sourceId: null, signedInApp: false })).toBe(true);
    expect(appAccepted(rows).map((r) => r.id)).toEqual(["app", "app-unsigned", "other-import", "cf-approved-here"]);
    const card = acceptedQuotes(rows, "both");
    expect(card.count).toBe(4);
    expect(card.rows.map((r) => r.id)).not.toContain("ghl");
    expect(card.rows.every((r) => !r.id.startsWith("cf") || r.id === "cf-approved-here")).toBe(true);
    expect(card.toSchedule).toBe(0);
  });

  it("lists the newest first, for the brand, with the count and what they're worth", () => {
    const rows = [
      accepted({ id: "old", acceptedAt: at("2026-12-01"), value: 300 }),
      accepted({ id: "new", acceptedAt: at("2026-12-12"), value: 1200, brand: "lights" }),
      accepted({ id: "mid", acceptedAt: at("2026-12-08"), status: "converted", job: { id: "j", number: 3, open: true, scheduled: false } }),
      accepted({ id: "done", status: "converted", job: { id: "j2", number: 4, open: true, scheduled: true } }),
      accepted({ id: "cf", sourceId: "cf:est:C1:2025-05-01", signedInApp: false, acceptedAt: at("2026-12-13") }),
    ];
    const all = acceptedQuotes(rows, "both");
    expect(all.rows.map((r) => r.id)).toEqual(["new", "mid", "old"]);
    expect(all.rows.map((r) => r.next)).toEqual(["convert", "schedule", "convert"]);
    expect(all).toMatchObject({ count: 3, value: 1950, toConvert: 2, toSchedule: 1 });
    expect(acceptedQuotes(rows, "lights").rows.map((r) => r.id)).toEqual(["new"]);
    expect(acceptedQuotes(rows, "washing")).toMatchObject({ count: 2, value: 750 });
    expect(acceptedQuotes(rows, "both", 1)).toMatchObject({ count: 3, rows: [{ id: "new" }] });
    expect(acceptedQuotes([], "both")).toEqual({ count: 0, value: 0, toConvert: 0, toSchedule: 0, rows: [] });
  });

  it("says when it was accepted in the company's days", () => {
    expect(acceptedWhen(at("2026-12-14", "08:00"), "2026-12-14", NY)).toBe("Accepted today");
    // 11pm in New York on the 13th is already the 14th in UTC: still yesterday for the business.
    expect(acceptedWhen(new Date("2026-12-14T04:00:00Z").toISOString(), "2026-12-14", NY)).toBe("Accepted yesterday");
    expect(acceptedWhen(at("2026-12-10"), "2026-12-14", NY)).toBe("Accepted 4 days ago");
  });

  it("tells whether the deposit is in", () => {
    expect(depositState(null, 0)).toBe("none");
    expect(depositState(null, 150)).toBe("unpaid");
    expect(depositState({ status: "sent", total: 150, balance_due: 150 }, 150)).toBe("unpaid");
    expect(depositState({ status: "partially_paid", total: 150, balance_due: 50 }, 150)).toBe("part");
    expect(depositState({ status: "paid", total: 150, balance_due: 0 }, 150)).toBe("paid");
    expect(depositState({ status: "sent", total: 150, balance_due: 0 }, 150)).toBe("paid");
    expect(depositState({ status: "draft", total: 150, balance_due: 150 }, 150)).toBe("unpaid");
    // A voided deposit invoice: back to what the quote asks for.
    expect(depositState({ status: "void", total: 150, balance_due: 0 }, 0)).toBe("none");
    expect(depositState({ status: "void", total: 150, balance_due: 0 }, 150)).toBe("unpaid");
  });
});

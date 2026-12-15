/**
 * The office's home page, the daily glance (features/home/glance): who sees it and which of its
 * money cards, how it looks with nothing in it yet (the business before it switches over), today's
 * schedule a crew at a time with the Google Calendar estimates, the brand switch, and Customize's
 * saves. Its sums are core homeDashboard.ts's (packages/core/test/homeDashboard.test.ts). Also the
 * goals and ad spend settings' helpers.
 */
import type { CalendarItem, ScheduleVisit } from "@crewtavo/core/homeDashboard";
import { DEFAULT_LAYOUT } from "@crewtavo/core/homeDashboard";
import { addDays } from "@crewtavo/core/time";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Dashboard } from "../src/features/home/types";
import { todayIn } from "../src/lib/format";

const COMPANY = "0f0f0f0f-0000-4000-8000-000000000000";
const TZ = "America/New_York";
type Perm = "sales" | "invoices" | "reports" | "equipment" | "schedule" | "apps";
const me: { role: string; permissions: Perm[] } = { role: "owner", permissions: [] };

vi.mock("../src/lib/session", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/session")>();
  const session = () => ({
    ...me,
    userId: "u-will",
    profile: { user_id: "u-will", email: "will@example.com", full_name: "Will McHugh", phone: null },
    company: { id: COMPANY, name: "Outdoor Expert", timezone: TZ, currency: "USD", settings: {} },
    config: { features: {} },
    subcontractor: null,
  });
  return { ...real, useSession: session, useSessionIfAny: session };
});
// The crew's "install the app" card reads the browser, which a test has none of.
vi.mock("../src/features/field/InstallAppCard", () => ({ InstallAppCard: () => null }));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  api: { get: async () => ({}) },
  supabase: () => ({ from: () => ({ upsert: async () => ({ error: null }) }), rpc: async () => ({ data: null, error: null }) }),
}));

const { HomePage } = await import("../src/features/home/HomePage");
const { AcceptedCard, Attention, cardSpan, CustomizeList, GlancePage, greeting } = await import("../src/features/home/glance/GlancePage");
const { ACCEPTED_FILTER, glanceAccess, homeKey, isShownCalendar, resetPrefs, safeLink, savePrefs, seesGlance } = await import("../src/features/home/glance/data");
const { goalMonths, monthFromInput, monthLabel, spendSources } = await import("../src/features/settings/salesTargets");
const { CrewHoursCard } = await import("../src/features/home/glance/CrewHoursCard");
const { creditChoices, crewKey, earnedChoice, eligibleGuess, LogReviewDialog, ReviewsCard } = await import("../src/features/home/glance/ReviewsCard");
const { logReview } = await import("../src/features/home/glance/data");
const { bonusFromInput } = await import("../src/features/settings/ReviewBonusSettings");
type Data = typeof import("../src/features/home/glance/data");
type SalesData = Awaited<ReturnType<Data["loadSales"]>>;
type ScheduleData = Awaited<ReturnType<Data["loadSchedule"]>>;
type AcceptedData = Awaited<ReturnType<Data["loadAccepted"]>>;

const today = todayIn(TZ);
const at = (time: string, day = today) => new Date(`${day}T${time}:00-05:00`).toISOString();
const EMPTY_DASHBOARD: Dashboard = {
  workflow: { requests: { new: 0, assessment_complete: 0, overdue: 0 }, quotes: { awaiting: 0, awaiting_value: 0, approved: 0, approved_value: 0, draft: 0, draft_value: 0 }, jobs: { to_invoice: 0, to_invoice_value: 0, active: 0 }, invoices: { awaiting: 0, awaiting_value: 0, past_due: 0, past_due_value: 0, draft: 0 } },
  today: { total: 0, by_status: {}, visits: [] },
  receivables: { clients_owing: 0, total: 0, top: [] },
  month: { collected: 0, collected_last: 0, invoiced: 0, won: 0, won_count: 0 },
  attention: [{ kind: "visit", title: "Weather hold: Roof wash", detail: "Rain 80%", link: "/schedule" }],
};
const emptySchedule: ScheduleData = { visits: [], events: [], calendarConnected: false };
const emptySales: SalesData = { quotes: [], wins: [], leads: [], newToday: [], contacts: new Map() };
const emptyHistory = { rebook: { washing: 0, lights: 0 }, firstJob: new Map<string, string>() };

function render(element: ReactElement, data: { schedule?: ScheduleData; sales?: SalesData; accepted?: AcceptedData; dashboard?: Dashboard } = {}) {
  const client = new QueryClient();
  client.setQueryData(homeKey(COMPANY, "layout", ""), { layout: DEFAULT_LAYOUT, brand: "both" });
  client.setQueryData(homeKey(COMPANY, "schedule", today), data.schedule ?? emptySchedule);
  client.setQueryData(homeKey(COMPANY, "sales", today), data.sales ?? emptySales);
  client.setQueryData(homeKey(COMPANY, "money", today), { invoices: [], payments: [] });
  client.setQueryData(homeKey(COMPANY, "targets", today), { goals: [], spend: [] });
  client.setQueryData(homeKey(COMPANY, "history", today), emptyHistory);
  client.setQueryData(homeKey(COMPANY, "crewhours", today), { visits: [], jobs: [], entries: [] });
  client.setQueryData(homeKey(COMPANY, "reviews", today), { reviews: [], team: [] });
  client.setQueryData(homeKey(COMPANY, "accepted", today), data.accepted ?? []);
  client.setQueryData(["dashboard", COMPANY], data.dashboard ?? EMPTY_DASHBOARD);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)));
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

beforeEach(() => {
  me.role = "owner";
  me.permissions = [];
});

describe("who sees what", () => {
  const none = { sales: false, numbers: false, money: false, editTargets: false, connectCalendars: false, crewHours: false, reviews: false, logReviews: false };

  it("gives owners everything", () => {
    expect(glanceAccess({ role: "owner", permissions: [] })).toEqual({ sales: true, numbers: true, money: true, editTargets: true, connectCalendars: true, crewHours: true, reviews: true, logReviews: true });
    expect(seesGlance({ role: "owner" })).toBe(true);
  });

  it("keeps the money tiles and revenue per crew-hour to owners and admins: never the office, even with Finance and metrics", () => {
    expect(glanceAccess({ role: "admin", permissions: ["sales", "invoices", "reports"] })).toEqual({ ...none, sales: true, numbers: true, money: true, editTargets: true, crewHours: true, reviews: true, logReviews: true });
    expect(glanceAccess({ role: "office", permissions: ["sales", "invoices", "reports"] })).toEqual({ ...none, sales: true, reviews: true, logReviews: true });
    expect(glanceAccess({ role: "admin", permissions: ["sales"] })).toEqual({ ...none, sales: true, reviews: true, logReviews: true });
  });

  it("gives the numbers only with the quotes they're worked out from, and the crew-hours with Finance and metrics", () => {
    expect(glanceAccess({ role: "admin", permissions: ["invoices", "reports"] })).toMatchObject({ sales: false, numbers: false, money: true, crewHours: true });
  });

  it("offers to connect a calendar only to admins with the apps area", () => {
    expect(glanceAccess({ role: "admin", permissions: ["apps"] }).connectCalendars).toBe(true);
    expect(glanceAccess({ role: "office", permissions: ["apps", "sales"] }).connectCalendars).toBe(false);
  });

  it("gives an estimator leads, quotes and the reviews, but no money and no logging reviews", () => {
    expect(glanceAccess({ role: "estimator", permissions: ["sales", "schedule", "reports", "invoices"] })).toEqual({ ...none, sales: true, reviews: true });
  });

  it("keeps the crew on their own home", () => {
    expect(seesGlance({ role: "crew_lead" })).toBe(false);
    expect(seesGlance({ role: "field_crew" })).toBe(false);
    expect(seesGlance({ role: "subcontractor" })).toBe(false);
  });
});

describe("the home page", () => {
  it("shows field crew their day, as before", () => {
    me.role = "field_crew";
    const html = text(render(createElement(HomePage)));
    expect(html).toContain("Today's appointments");
    expect(html).not.toContain("Customize");
  });

  it("shows the owner an honest empty glance before there's any data, with no weather anywhere", () => {
    const html = text(render(createElement(HomePage)));
    expect(html).toMatch(/Good (morning|afternoon|evening), Will/);
    for (const words of ["Both", "Christmas Lights", "Pressure Washing", "Customize", "New leads today", "Not contacted", "Everyone reached", "Estimates to send", "Jobs today", "Nothing booked", "Collected today", "Money owed", "Nothing on the schedule today", "Tomorrow: 0 jobs, 0 estimates", "Connect Google Calendar", "Sold this month", "Set a goal", "Close rate, last 30 days", "Average ticket, last 30 days", "Cost per customer, this month", "Add this month's ad spend", "This month · Christmas Lights", "This month · Pressure Washing", "Follow-ups", "No quotes waiting", "Never priced: 0", "Nobody owes you anything", "Revenue per crew-hour", "Fills in once the crew clocks in on jobs in the app", "Weekly reviews", "This week: 0 reviews", "Log a review", "Bonus this week ($10 a review)", "Accepted", "No accepted quotes waiting."]) {
      expect(html).toContain(words);
    }
    expect(html).not.toMatch(/weather/i);
    expect(html).not.toContain("Missed calls");
    expect(html).not.toContain("Needs attention");
    expect(html).not.toContain("100K");
  });

  it("leaves the money cards out for the office without Finance and metrics or invoices", () => {
    me.role = "office";
    me.permissions = ["sales"];
    const html = text(render(createElement(GlancePage)));
    expect(html).toContain("Follow-ups");
    expect(html).not.toContain("Sold this month");
    expect(html).not.toContain("This month ·");
    expect(html).not.toContain("Collected today");
    expect(html).not.toContain("Money owed");
  });

  it("shows an admin with Finance and metrics but not quotes no sales tiles, rather than tiles that never fill", () => {
    me.role = "admin";
    me.permissions = ["invoices", "reports"];
    const html = text(render(createElement(GlancePage)));
    expect(html).not.toContain("Sold this month");
    expect(html).not.toContain("This month ·");
    expect(html).toContain("Money owed");
  });

  it("shows the office no money at all, even with Finance and metrics and invoices, but does show the reviews", () => {
    me.role = "office";
    me.permissions = ["sales", "invoices", "reports"];
    const html = text(render(createElement(GlancePage)));
    for (const words of ["Sold this month", "Close rate", "Average ticket", "Cost per customer", "This month ·", "Collected today", "Money owed", "Revenue per crew-hour"]) expect(html).not.toContain(words);
    expect(html).toContain("Follow-ups");
    expect(html).toContain("Weekly reviews");
    expect(html).toContain("Log a review");
  });

  it("tells the office no calendar is connected, without a link to a settings page they don't have", () => {
    me.role = "office";
    me.permissions = ["sales"];
    const html = text(render(createElement(GlancePage)));
    expect(html).toContain("No Google Calendar connected for estimates");
    expect(html).not.toContain("Connect Google Calendar");
  });

  it("doesn't let Customize or the reset save anything before the person's layout has loaded", () => {
    const client = new QueryClient();
    for (const part of ["schedule", "sales", "money", "targets", "history"]) client.setQueryData(homeKey(COMPANY, part, today), part === "schedule" ? emptySchedule : part === "sales" ? emptySales : part === "money" ? { invoices: [], payments: [] } : part === "targets" ? { goals: [], spend: [] } : emptyHistory);
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(GlancePage))));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="Loading your layout…"[^>]*>.*?Customize/);
  });

  it("offers the pencil on the month's goal to the owner and admins", () => {
    expect(render(createElement(GlancePage))).toContain("Change this month&#x27;s lights goal");
    me.role = "admin";
    me.permissions = ["sales", "invoices", "reports"];
    expect(render(createElement(GlancePage))).toContain("Change this month&#x27;s lights goal");
  });

  it("splits today's schedule by crew, then Unassigned, then the Google Calendar estimates, and counts tomorrow", () => {
    const visit = (over: Partial<ScheduleVisit & { price: number | null }>): ScheduleVisit & { price: number | null } => ({
      id: "v", title: "House wash", client: "Jane Doe", town: "Milton", day: today, startsAt: at("09:00"), endsAt: at("11:00"), status: "scheduled",
      crewId: null, crewName: null, crewColor: null, people: [], clockedIn: false, brand: "washing", jobId: null, value: null, price: null, ...over,
    });
    const event: CalendarItem = { id: "e1", title: "Estimate: Sam Hill", startsAt: at("15:00"), endsAt: at("15:30"), allDay: false, startsOn: today, endsOn: today, location: "12 Oak St", url: "https://calendar.google.com/event?eid=1", calendar: "Will's estimates", color: null };
    const schedule: ScheduleData = {
      visits: [
        visit({ id: "a", crewId: "c1", crewName: "Blue crew", people: [{ id: "u1", name: "Mike Lee" }], startsAt: at("08:00") }),
        visit({ id: "b", crewId: "c2", crewName: "Red crew", title: "Roofline lights", brand: "lights", client: "Ann Ray" }),
        visit({ id: "c", client: "Bo Fox" }),
        visit({ id: "d", day: addDays(today, 1) }),
        visit({ id: "f", day: addDays(today, 1), kind: "assessment", client: "Cy Low" }),
        visit({ id: "g", kind: "task", title: "Shop day", client: null }),
        visit({ id: "h", kind: "assessment", title: "Roof", client: "Dee Ash", crewId: "c1", crewName: "Blue crew" }),
      ],
      events: [event, { ...event, id: "e2", startsOn: addDays(today, 1), endsOn: addDays(today, 1) }],
      calendarConnected: true,
    };
    const html = render(createElement(GlancePage), { schedule });
    const words = text(html);
    const order = ["Blue crew", "Red crew", "Unassigned", "Estimates (Google Calendar)"].map((w) => words.indexOf(w));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(words).toContain("Jane Doe · House wash");
    expect(words).toContain("Milton · Mike");
    expect(words).toContain("Estimate: Sam Hill");
    expect(html).toContain('href="https://calendar.google.com/event?eid=1"');
    expect(words).toContain("Tomorrow: 1 job, 2 estimates");
    expect(words).toContain("Jobs today 3");
    expect(words).toContain("Task: Shop day");
    expect(words).toContain("Estimate: Dee Ash · Roof");
    expect(words).not.toContain("Connect Google Calendar");
  });

  it("shows one brand's month card full width when the switch is on that brand", () => {
    const client = new QueryClient();
    client.setQueryData(homeKey(COMPANY, "layout", ""), { layout: DEFAULT_LAYOUT, brand: "lights" });
    for (const part of ["schedule", "sales", "money", "targets", "history"]) client.setQueryData(homeKey(COMPANY, part, today), part === "schedule" ? emptySchedule : part === "sales" ? emptySales : part === "money" ? { invoices: [], payments: [] } : part === "targets" ? { goals: [], spend: [] } : emptyHistory);
    const html = text(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(GlancePage)))));
    expect(html).toContain("This month · Christmas Lights");
    expect(html).not.toContain("This month · Pressure Washing");
  });

  it("goes by the person's saved layout: hidden cards stay off, the rest in their order", () => {
    const client = new QueryClient();
    client.setQueryData(homeKey(COMPANY, "layout", ""), { layout: { order: ["owed", "today", "schedule", "kpis", "month", "followups", "attention"], hidden: ["followups"] }, brand: "both" });
    for (const part of ["schedule", "sales", "money", "targets", "history"]) client.setQueryData(homeKey(COMPANY, part, today), part === "schedule" ? emptySchedule : part === "sales" ? emptySales : part === "money" ? { invoices: [], payments: [] } : part === "targets" ? { goals: [], spend: [] } : emptyHistory);
    const html = text(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(GlancePage)))));
    expect(html).not.toContain("Follow-ups");
    expect(html.indexOf("All invoices")).toBeLessThan(html.indexOf("New leads today"));
  });

  it("puts Follow-ups and Money owed side by side only when they're next to each other", () => {
    expect(cardSpan(["today", "followups", "owed"], "followups")).toBe(7);
    expect(cardSpan(["today", "followups", "owed"], "owed")).toBe(5);
    expect(cardSpan(["owed", "followups"], "owed")).toBe(5);
    expect(cardSpan(["followups", "attention", "owed"], "followups")).toBe(12);
    expect(cardSpan(["followups", "attention", "owed"], "owed")).toBe(12);
    expect(cardSpan(["today", "followups"], "followups")).toBe(12);
  });

  it("shows a crew's own calendar and the Google calendars for estimates, not personal or 'busy only' ones", () => {
    const cal = { enabled: true, app: "google_calendar", crew_id: null, show_details: true };
    expect(isShownCalendar(cal)).toBe(true);
    expect(isShownCalendar({ ...cal, enabled: false })).toBe(false);
    expect(isShownCalendar({ ...cal, show_details: false })).toBe(false);
    expect(isShownCalendar({ ...cal, app: "outlook_calendar" })).toBe(false);
    expect(isShownCalendar({ ...cal, app: "ics_calendar", crew_id: "c1" })).toBe(true);
  });

  it("greets by the company's time of day", () => {
    expect(greeting(TZ, new Date("2026-12-01T13:00:00Z"))).toBe("Good morning");
    expect(greeting(TZ, new Date("2026-12-01T19:00:00Z"))).toBe("Good afternoon");
    expect(greeting(TZ, new Date("2026-12-02T01:00:00Z"))).toBe("Good evening");
  });

  it("opens only web links from someone else's calendar", () => {
    expect(safeLink("https://calendar.google.com/x")).toBe("https://calendar.google.com/x");
    expect(safeLink("javascript:alert(1)")).toBeNull();
    expect(safeLink(null)).toBeNull();
  });
});

describe("the Accepted card", () => {
  type Row = AcceptedData[number];
  const row = (over: Partial<Row>): Row => ({
    id: "q1", number: 101, title: "House wash", client: "Jane Doe", clientId: "c1", value: 450, brand: "washing", status: "approved",
    acceptedAt: at("09:00"), sourceId: null, signedInApp: true, changeOrder: false, job: null, deposit: "none", ...over,
  });
  const card = (data: AcceptedData | undefined, brand: "both" | "lights" | "washing" = "both", extra: { pending?: boolean; error?: unknown } = {}) =>
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AcceptedCard, { brand, today, tz: TZ, data, ...extra })));

  it("is on the owner's and office's home, right after Today, and not for someone without quotes", () => {
    const owner = text(render(createElement(GlancePage)));
    expect(owner.indexOf("Accepted")).toBeGreaterThan(owner.indexOf("New leads today"));
    expect(owner.indexOf("Accepted")).toBeLessThan(owner.indexOf("Nothing on the schedule today"));
    me.role = "office";
    me.permissions = ["sales"];
    expect(text(render(createElement(GlancePage)))).toContain("No accepted quotes waiting.");
    me.role = "admin";
    me.permissions = ["invoices"];
    expect(text(render(createElement(GlancePage)))).not.toContain("No accepted quotes waiting");
  });

  it("shows each waiting quote with its client, quote, amount, day, deposit and next step", () => {
    const html = card([
      row({ id: "q1", client: "Jane Doe", deposit: "paid", value: 1450 }),
      row({ id: "q2", number: 102, client: "Sam Hill", title: "Roofline lights", brand: "lights", acceptedAt: at("09:00", addDays(today, -2)), status: "converted", job: { id: "j9", number: 55, open: true, scheduled: false }, deposit: "unpaid" }),
    ]);
    const words = text(html);
    for (const w of ["Jane Doe", "Washing", "Quote #101 · House wash", "Accepted today", "Deposit paid", "$1,450", "Convert to job", "Sam Hill", "Lights", "Quote #102 · Roofline lights", "Accepted 2 days ago", "Deposit not paid", "Job #55 not scheduled", "Schedule", "2 accepted quotes, $1,900", "To convert 1 · To schedule 1"]) expect(words).toContain(w);
    expect(html).toContain('href="/quotes/q1"');
    expect(html).toContain('href="/jobs/j9"');
    // Newest first.
    expect(words.indexOf("Jane Doe")).toBeLessThan(words.indexOf("Sam Hill"));
  });

  it("goes by the brand switch", () => {
    const data = [row({ id: "w", client: "Wash Client" }), row({ id: "l", client: "Light Client", brand: "lights" })];
    expect(text(card(data, "lights"))).toContain("Light Client");
    expect(text(card(data, "lights"))).not.toContain("Wash Client");
    expect(text(card(data, "washing"))).not.toContain("Light Client");
  });

  it("never lists the approved estimates brought in from Customer Factor, or jobs already booked", () => {
    const words = text(card([
      row({ id: "cf", client: "Old CF Client", sourceId: "cf:est:C12:2025-04-01", signedInApp: false }),
      row({ id: "booked", client: "Booked Client", status: "converted", job: { id: "j", number: 1, open: true, scheduled: true } }),
    ]));
    expect(words).toContain("No accepted quotes waiting.");
    expect(words).not.toContain("Old CF Client");
    expect(words).not.toContain("Booked Client");
    // The database filter: the app's own quotes, or an imported one with an approval made in the app.
    expect(ACCEPTED_FILTER).toBe('source_id.is.null,and(source_id.not.like."cf:*",source_id.not.like."ghl:*"),approval.not.is.null');
  });

  it("says when it's loading or couldn't load", () => {
    expect(card(undefined, "both", { pending: true })).toContain("skeleton");
    expect(text(card(undefined, "both", { error: new Error("boom") }))).toContain("Couldn't load the accepted quotes");
  });

  it("keeps Needs attention from repeating an approved quote while Accepted shows it", () => {
    const dashboard: Dashboard = { ...EMPTY_DASHBOARD, attention: [{ kind: "quote", title: "Quote #7 approved: convert to a job", detail: "House wash", link: "/quotes/q7" }, { kind: "quote", title: "Quote #8: changes requested", detail: "Roof", link: "/quotes/q8" }] };
    const withCard = text(render(createElement(Attention, { money: true, accepted: true }), { dashboard }));
    expect(withCard).not.toContain("Quote #7 approved");
    expect(withCard).toContain("Quote #8: changes requested");
    expect(text(render(createElement(Attention, { money: true, accepted: false }), { dashboard }))).toContain("Quote #7 approved");
  });
});

describe("Customize", () => {
  it("lists only the cards the person may see, ticked unless hidden", () => {
    const html = renderToStaticMarkup(createElement(CustomizeList, { layout: { ...DEFAULT_LAYOUT, hidden: ["schedule"] }, access: { sales: true, numbers: false, money: false, editTargets: false, connectCalendars: false }, onChange: () => undefined }));
    const words = text(html);
    expect(words).toContain("Today's schedule");
    expect(words).toContain("Follow-ups");
    expect(words).not.toContain("Sales numbers");
    expect(words).not.toContain("Money owed");
    expect(words).toContain("Accepted");
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(5);
    expect((html.match(/checked=""/g) ?? []).length).toBe(4);
  });

  it("saves the person's own row with the layout and brand, and a reset keeps the brand with the usual layout", async () => {
    const writes: unknown[] = [];
    const db = { from: (table: string) => ({ upsert: async (row: unknown) => (writes.push({ table, row }), { error: null }) }) };
    await savePrefs(db, COMPANY, "u-will", { layout: { order: [...DEFAULT_LAYOUT.order], hidden: ["kpis"] }, brand: "lights" });
    await resetPrefs(db, COMPANY, "u-will", "lights");
    expect(writes).toEqual([
      { table: "home_layouts", row: { company_id: COMPANY, user_id: "u-will", layout: { order: DEFAULT_LAYOUT.order, hidden: ["kpis"] }, brand: "lights" } },
      { table: "home_layouts", row: { company_id: COMPANY, user_id: "u-will", layout: {}, brand: "lights" } },
    ]);
  });

  it("says when a save fails", async () => {
    const db = { from: () => ({ upsert: async () => ({ error: { message: "permission denied" } }) }) };
    await expect(savePrefs(db, COMPANY, "u-will", { layout: DEFAULT_LAYOUT, brand: "both" })).rejects.toThrow("permission denied");
  });
});

describe("sales goals and ad spend settings", () => {
  it("offers every month of this year and next", () => {
    const months = goalMonths("2026-12-01");
    expect(months).toHaveLength(24);
    expect(months[0]).toBe("2026-01-01");
    expect(months[23]).toBe("2027-12-01");
    expect(monthLabel("2026-12-01")).toBe("Dec");
    expect(monthLabel("2027-01-01", true)).toBe("January 2027");
  });

  it("lists the usual spend sources, then saved ones, each once whatever its capitals", () => {
    expect(spendSources([])).toEqual(["Facebook Ads", "Yard signs", "Google", "Other"]);
    expect(spendSources(["Nextdoor", "google", "  Door   hangers "], ["Before tracking", "Referral"])).toEqual(["Facebook Ads", "Yard signs", "Google", "Other", "Nextdoor", "Door hangers", "Referral"]);
  });

  it("reads the month picker", () => {
    expect(monthFromInput("2026-12")).toBe("2026-12-01");
    expect(monthFromInput("2026-13")).toBeNull();
    expect(monthFromInput("")).toBeNull();
  });
});

/* ------------------------------------------------------------ Revenue per crew-hour */

describe("revenue per crew-hour", () => {
  // Wednesday, December 2, 2026: the week is Monday Nov 30 to Sunday Dec 6.
  const DAY = "2026-12-02";
  const iso = (day: string, time: string) => new Date(`${day}T${time}:00-05:00`).toISOString();
  const data = {
    visits: [
      { id: "a", jobId: null, day: DAY, status: "completed", kind: "job", price: 600, brand: "washing" as const },
      { id: "b", jobId: null, day: "2026-12-01", status: "completed", kind: "job", price: 900, brand: "lights" as const },
      { id: "c", jobId: null, day: "2026-11-24", status: "completed", kind: "job", price: 400, brand: "washing" as const },
    ],
    jobs: [],
    entries: [
      { visitId: "a", jobId: null, userId: "u1", startedAt: iso(DAY, "08:00"), endedAt: iso(DAY, "12:00"), category: "washing" },
      { visitId: "b", jobId: null, userId: "u1", startedAt: iso("2026-12-01", "08:00"), endedAt: iso("2026-12-01", "11:00"), category: "lights" },
      { visitId: "c", jobId: null, userId: "u1", startedAt: iso("2026-11-24", "08:00"), endedAt: iso("2026-11-24", "12:00"), category: "washing" },
    ],
  };
  const show = (props: Partial<Parameters<typeof CrewHoursCard>[0]> = {}) =>
    text(renderToStaticMarkup(createElement(CrewHoursCard, { brand: "both", today: DAY, tz: TZ, data, ...props })));

  it("shows this week's $ per crew-hour against last week's, with a chip for each day", () => {
    const html = show();
    // $1,500 over 7 hours this week; last week $400 over 4.
    expect(html).toContain("This week, Monday to Sunday");
    expect(html).toContain("$214 / crew-hour");
    expect(html).toContain("$1,500 from 2 finished job visits · 7 crew-hours");
    expect(html).toContain("Last week $100 / crew-hour");
    expect(html).toContain("▲ $114 vs last week");
    for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) expect(html).toContain(d);
    expect(html).not.toContain("Fills in once");
  });

  it("shows a day's revenue, crew-hours and $ per hour when it's tapped", () => {
    const html = show({ initialDay: "2026-12-01" });
    expect(html).toContain("Tuesday, Dec 1");
    expect(html).toContain("$300 / crew-hour");
    expect(html).toContain("$900 from 1 finished job visit · 3 crew-hours");
    expect(html).not.toContain("Last week");
    const raw = renderToStaticMarkup(createElement(CrewHoursCard, { brand: "both", today: DAY, tz: TZ, data, initialDay: "2026-12-01" }));
    expect(raw).toMatch(/aria-pressed="true"[^>]*aria-label="Tuesday, Dec 1: \$900, 3 crew-hours, \$300 a crew-hour"/);
  });

  it("goes by the brand switch", () => {
    expect(show({ brand: "washing" })).toContain("$150 / crew-hour");
    expect(show({ brand: "lights" })).toContain("$300 / crew-hour");
  });

  it("is honest before anyone clocks in on a job", () => {
    const html = show({ data: { ...data, entries: [] } });
    expect(html).toContain("– / crew-hour");
    expect(html).toContain("Fills in once the crew clocks in on jobs in the app.");
    const nothing = show({ data: { visits: [], jobs: [], entries: [] } });
    expect(nothing).toContain("No finished jobs yet this week");
  });

  it("holds back the rate with under an hour on the clock, and says so", () => {
    const html = show({ data: { visits: [data.visits[0]!], jobs: [], entries: [{ ...data.entries[0]!, endedAt: iso(DAY, "08:20") }] } });
    // $600 over 20 minutes would read $1,800 an hour.
    expect(html).toContain("– / crew-hour");
    expect(html).not.toContain("$1,800");
    expect(html).toContain("0.3 crew-hours");
    expect(html).toContain("Not enough clock time yet: the $ per crew-hour shows from 1 crew-hour on.");
    expect(html).not.toContain("Fills in once");
  });

  it("leaves out archived jobs", () => {
    const withArchived = {
      ...data,
      visits: [...data.visits, { id: "z", jobId: "gone", day: DAY, status: "completed", kind: "job", price: null, brand: "washing" as const }],
      jobs: [{ id: "gone", total: 5000, perVisit: false, monthly: false, archived: true }],
      entries: [...data.entries, { visitId: "z", jobId: "gone", userId: "u1", startedAt: iso(DAY, "13:00"), endedAt: iso(DAY, "15:00"), category: "washing" }],
    };
    expect(show({ data: withArchived })).toContain("$1,500 from 2 finished job visits · 7 crew-hours");
  });
});

/* ------------------------------------------------------------ Weekly reviews */

describe("weekly reviews", () => {
  const DAY = "2026-12-02";
  const team = [
    { userId: "mike", name: "Mike Lee", active: true, role: "field_crew" },
    { userId: "ana", name: "Ana Ruiz", active: true, role: "crew_lead" },
    { userId: "old", name: "Old Hand", active: false, role: "field_crew" },
    { userId: "sub", name: "Sub Guy", active: true, role: "subcontractor" },
  ];
  const review = (over: Record<string, unknown>) => ({ kind: "logged" as const, id: "r", day: DAY, rating: 5, reviewer: "Ann Ray", clientId: null, clientName: null, text: null, source: "google", credited: [] as string[], ...over });
  const data = {
    team,
    reviews: [
      review({ id: "r1", clientName: "Ann Ray", text: "Spotless driveway, great crew", credited: ["mike", "ana"] }),
      review({ id: "r2", kind: "google", reviewer: "Bo Fox", rating: 4, day: "2026-11-30", credited: ["mike"], auto: true }),
      review({ id: "r3", kind: "google", reviewer: null, day: "2026-12-01" }),
      review({ id: "r4", day: "2026-11-20", credited: ["ana"] }),
    ],
  };
  const show = (props: Partial<Parameters<typeof ReviewsCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(ReviewsCard, { today: DAY, tz: TZ, data, bonus: 10, canLog: true, companyId: COMPANY, ...props }))));

  it("counts this week's reviews, lists them with stars and who earned them, and adds up the bonuses", () => {
    const html = text(show());
    expect(html).toContain("This week: 3 reviews");
    expect(html).toContain("Ann Ray");
    expect(html).toContain("Spotless driveway, great crew");
    expect(html).toContain("Earned by Mike, Ana");
    expect(html).toContain("Bo Fox");
    expect(html).toContain("Earned by Mike (from their last job)");
    expect(html).toContain("A Google user");
    // Each person credited earns the whole $10.
    expect(html).toContain("Mike 2 · $20");
    expect(html).toContain("Ana 1 · $10");
    expect(html).toContain("Log a review");
    expect(show()).toContain('aria-label="5 out of 5 stars"');
    // Last week's isn't in this week's list.
    expect(html).not.toContain("Nov 20");
  });

  it("draws 8 weeks of reviews", () => {
    expect(show()).toContain('aria-label="Reviews a week, the last 8 weeks: 0, 0, 0, 0, 0, 1, 0, 3"');
  });

  it("asks 'Who earned it?' with a button for the office, and only says it to an estimator", () => {
    expect(show()).toMatch(/<button[^>]*>Who earned it\?<\/button>/);
    const estimator = show({ canLog: false });
    expect(estimator).toContain("Who earned it?");
    expect(estimator).not.toMatch(/<button[^>]*>Who earned it\?<\/button>/);
    expect(estimator).not.toContain("Log a review");
    // In amber like the button, not the red that means late.
    expect(estimator).not.toMatch(/class="[^"]*late[^"]*">Who earned it\?/);
  });

  it("is empty but useful before any review", () => {
    const html = text(show({ data: { team, reviews: [] } }));
    expect(html).toContain("This week: 0 reviews");
    expect(html).toContain("No reviews yet this week.");
    expect(html).toContain("nobody yet");
  });

  it("offers the team, not subs or people who left, as who earned it (unless already credited)", () => {
    expect(creditChoices(team).map((p) => p.userId)).toEqual(["ana", "mike"]);
    expect(creditChoices(team, ["old"]).map((p) => p.userId)).toEqual(["ana", "mike", "old"]);
  });

  it("ticks the guess until someone changes the boxes, and then keeps their choice", () => {
    expect(earnedChoice(null, ["mike", "ana"])).toEqual(["mike", "ana"]);
    expect(earnedChoice(null, undefined)).toEqual([]);
    expect(earnedChoice(["ana"], ["mike", "ana"])).toEqual(["ana"]);
    expect(earnedChoice([], ["mike"])).toEqual([]);
  });

  it("opens Log a review with today's date, 5 stars, Google, and everyone from the customer's last job ticked", () => {
    const client = new QueryClient();
    // The guess had a sub and someone who has left on that job too: neither is ticked.
    client.setQueryData(crewKey(COMPANY, "c-ann", DAY), ["mike", "sub", "old"]);
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(LogReviewDialog, { open: true, onClose: () => {}, companyId: COMPANY, tz: TZ, today: DAY, team, initial: { client: { id: "c-ann", display_name: "Ann Ray" } } }))),
    );
    expect(html).toContain(`value="${DAY}"`);
    expect(html).toMatch(/aria-checked="true" tabindex="0" aria-label="5 stars"/);
    // One Tab stop for the stars: the others are reached with the arrow keys.
    expect(html.match(/role="radio" aria-checked="false" tabindex="-1"/g)).toHaveLength(4);
    expect(html).not.toContain('aria-label="Stars"');
    expect(html).toMatch(/<option value="google" selected="">Google<\/option>/);
    expect(html).toContain('value="Ann Ray"');
    expect(html).toMatch(/<input type="checkbox" checked=""\/>Mike Lee/);
    expect(html).toMatch(/<input type="checkbox"\/>Ana Ruiz/);
    expect(text(html)).toContain("Ticked: everyone who worked their last job.");
    expect(html).not.toContain("Sub Guy");
    expect(html).not.toContain("Old Hand");
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>[^<]*Log review/);
  });

  it("waits for the last job's crew before Log review can save", () => {
    // Nothing known yet for this customer: the lookup is still running.
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(LogReviewDialog, { open: true, onClose: () => {}, companyId: COMPANY, tz: TZ, today: DAY, team, initial: { client: { id: "c-slow", display_name: "Slow Lookup" } } }))),
    );
    expect(text(html)).toContain("Looking up who worked their last job");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/);
  });

  it("keeps only people who can be ticked from the guess", () => {
    expect(eligibleGuess(["mike", "sub", "old", "ana"], team)).toEqual(["mike", "ana"]);
    expect(eligibleGuess(undefined, team)).toBeUndefined();
  });

  it("on a retry after the review saved, only saves who earned it (never logs it twice)", async () => {
    const saved: string[] = [];
    // The test's database has no insert: a second logged review would throw.
    await expect(logReview(COMPANY, { day: DAY, rating: 5, clientId: null, reviewer: "Ann", text: "", source: "google", earnedBy: ["mike"] }, "r-saved", (id) => saved.push(id))).resolves.toBe("r-saved");
    expect(saved).toEqual([]);
  });

  it("says so when the customer had no job in 60 days", () => {
    const client = new QueryClient();
    client.setQueryData(crewKey(COMPANY, "c-new", DAY), []);
    const html = text(renderToStaticMarkup(
      createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(LogReviewDialog, { open: true, onClose: () => {}, companyId: COMPANY, tz: TZ, today: DAY, team, initial: { client: { id: "c-new", display_name: "New Person" } } }))),
    ));
    expect(html).toContain("Nobody worked a job for them in the last 60 days");
  });

  it("shows the crew their own reviews this week on their home", () => {
    me.role = "field_crew";
    const client = new QueryClient();
    client.setQueryData(["dashboard", COMPANY], EMPTY_DASHBOARD);
    const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
    client.setQueryData(["home", COMPANY, "own-reviews", "u-will", monday], [{ userId: "u-will", day: today }, { userId: "u-will", day: monday }]);
    const html = text(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(HomePage)))));
    expect(html).toContain("Your reviews this week: 2 (bonus $20)");
    expect(html).not.toContain("Weekly reviews");
  });

  it("doesn't show a subcontractor a review count they can't earn", () => {
    me.role = "subcontractor";
    const client = new QueryClient();
    client.setQueryData(["dashboard", COMPANY], EMPTY_DASHBOARD);
    const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
    client.setQueryData(["home", COMPANY, "own-reviews", "u-will", monday], []);
    const html = text(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(HomePage)))));
    expect(html).not.toContain("Your reviews this week");
  });

  it("reads the bonus typed in Settings", () => {
    expect(bonusFromInput("10")).toBe(10);
    expect(bonusFromInput("$12.50")).toBe(12.5);
    expect(bonusFromInput("0")).toBe(0);
    expect(bonusFromInput("1001")).toBeNull();
    expect(bonusFromInput("ten")).toBeNull();
    expect(bonusFromInput("")).toBeNull();
  });
});

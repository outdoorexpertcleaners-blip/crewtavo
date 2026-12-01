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
const { cardSpan, CustomizeList, GlancePage, greeting } = await import("../src/features/home/glance/GlancePage");
const { glanceAccess, homeKey, isShownCalendar, resetPrefs, safeLink, savePrefs, seesGlance } = await import("../src/features/home/glance/data");
const { goalMonths, monthFromInput, monthLabel, spendSources } = await import("../src/features/settings/salesTargets");
type Data = typeof import("../src/features/home/glance/data");
type SalesData = Awaited<ReturnType<Data["loadSales"]>>;
type ScheduleData = Awaited<ReturnType<Data["loadSchedule"]>>;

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

function render(element: ReactElement, data: { schedule?: ScheduleData; sales?: SalesData } = {}) {
  const client = new QueryClient();
  client.setQueryData(homeKey(COMPANY, "layout", ""), { layout: DEFAULT_LAYOUT, brand: "both" });
  client.setQueryData(homeKey(COMPANY, "schedule", today), data.schedule ?? emptySchedule);
  client.setQueryData(homeKey(COMPANY, "sales", today), data.sales ?? emptySales);
  client.setQueryData(homeKey(COMPANY, "money", today), { invoices: [], payments: [] });
  client.setQueryData(homeKey(COMPANY, "targets", today), { goals: [], spend: [] });
  client.setQueryData(homeKey(COMPANY, "history", today), emptyHistory);
  client.setQueryData(["dashboard", COMPANY], EMPTY_DASHBOARD);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)));
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

beforeEach(() => {
  me.role = "owner";
  me.permissions = [];
});

describe("who sees what", () => {
  it("gives owners everything", () => {
    expect(glanceAccess({ role: "owner", permissions: [] })).toEqual({ sales: true, numbers: true, money: true, editTargets: true, connectCalendars: true });
    expect(seesGlance({ role: "owner" })).toBe(true);
  });

  it("gives the office the numbers only with Finance and metrics, and the goals stay the owner's and admins'", () => {
    expect(glanceAccess({ role: "office", permissions: ["sales", "invoices", "reports"] })).toEqual({ sales: true, numbers: true, money: true, editTargets: false, connectCalendars: false });
    expect(glanceAccess({ role: "office", permissions: ["sales", "invoices"] })).toMatchObject({ numbers: false, money: true });
    expect(glanceAccess({ role: "admin", permissions: ["sales"] })).toEqual({ sales: true, numbers: false, money: false, editTargets: false, connectCalendars: false });
  });

  it("gives the numbers only with the quotes they're worked out from", () => {
    expect(glanceAccess({ role: "office", permissions: ["invoices", "reports"] })).toMatchObject({ sales: false, numbers: false, money: true });
  });

  it("offers to connect a calendar only to admins with the apps area", () => {
    expect(glanceAccess({ role: "admin", permissions: ["apps"] }).connectCalendars).toBe(true);
    expect(glanceAccess({ role: "office", permissions: ["apps", "sales"] }).connectCalendars).toBe(false);
  });

  it("gives an estimator leads and quotes but no money", () => {
    expect(glanceAccess({ role: "estimator", permissions: ["sales", "schedule"] })).toEqual({ sales: true, numbers: false, money: false, editTargets: false, connectCalendars: false });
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
    for (const words of ["Both", "Christmas Lights", "Pressure Washing", "Customize", "New leads today", "Not contacted", "Everyone reached", "Estimates to send", "Jobs today", "Nothing booked", "Collected today", "Money owed", "Nothing on the schedule today", "Tomorrow: 0 jobs, 0 estimates", "Connect Google Calendar", "Sold this month", "Set a goal", "Close rate, last 30 days", "Average ticket, last 30 days", "Cost per customer, this month", "Add this month's ad spend", "This month · Christmas Lights", "This month · Pressure Washing", "Follow-ups", "No quotes waiting", "Never priced: 0", "Nobody owes you anything"]) {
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

  it("shows the office with Finance and metrics but not quotes no sales tiles, rather than tiles that never fill", () => {
    me.role = "office";
    me.permissions = ["invoices", "reports"];
    const html = text(render(createElement(GlancePage)));
    expect(html).not.toContain("Sold this month");
    expect(html).not.toContain("This month ·");
    expect(html).toContain("Money owed");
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

  it("doesn't offer the pencil on the month's goal to the office, but does to the owner", () => {
    expect(render(createElement(GlancePage))).toContain("Change this month&#x27;s lights goal");
    me.role = "office";
    me.permissions = ["sales", "invoices", "reports"];
    const html = render(createElement(GlancePage));
    expect(html).toContain("This month · Christmas Lights");
    expect(html).not.toContain("Change this month&#x27;s lights goal");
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

describe("Customize", () => {
  it("lists only the cards the person may see, ticked unless hidden", () => {
    const html = renderToStaticMarkup(createElement(CustomizeList, { layout: { ...DEFAULT_LAYOUT, hidden: ["schedule"] }, access: { sales: true, numbers: false, money: false, editTargets: false, connectCalendars: false }, onChange: () => undefined }));
    const words = text(html);
    expect(words).toContain("Today's schedule");
    expect(words).toContain("Follow-ups");
    expect(words).not.toContain("Sales numbers");
    expect(words).not.toContain("Money owed");
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(4);
    expect((html.match(/checked=""/g) ?? []).length).toBe(3);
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

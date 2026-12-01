/**
 * What the daily-glance home page reads, a part at a time, so each card fills in as its part
 * arrives and a part someone isn't allowed to see is never asked for:
 *   * schedule: today's to two weeks' visits (who's on each, clock-ins), and today's and tomorrow's
 *     events from the calendars connected in Settings → Calendars: the Google calendars not tied to a
 *     crew are the estimate appointments; a crew's own calendar goes in that crew's column;
 *   * sales: quotes (the last 13 months, every one still open, and every win ever, for "new
 *     customer"), open leads and today's, and the texts, emails and calls out to those leads;
 *   * money: unpaid invoices (deposits included) and today's payments;
 *   * targets: this month's and last month's goals and ad spend;
 *   * history: who's due to be booked again (the sales board's Rebook column), and each client's
 *     first finished job (so an old Customer Factor customer isn't a "new customer");
 *   * layout: this person's card order, hidden cards and brand switch.
 * The sums are core homeDashboard.ts's. Long lists are read a page at a time (lib/paging everyRow).
 * Everything is the business's own day in its time zone.
 */
import { BRANDS, quoteBrand, requestBrand, type Brand } from "@crewtavo/core/pipeline";
import { addMonths, brandOfWords, DEFAULT_LAYOUT, isBrandChoice, OPEN_LEAD, readLayout, type BrandChoice, type CalendarItem, type FollowUpQuote, type HomeLayout, type Lead, type OwedInvoice, type ScheduleVisit } from "@crewtavo/core/homeDashboard";
import { isDealQuote, pastClients } from "@crewtavo/core/salesDates";
import { addDays, localDate, zonedTimeToUtc } from "@crewtavo/core/time";
import type { Json } from "@crewtavo/core/database";
import { supabase, unwrap } from "@/lib/api";
import { everyRow } from "@/lib/paging";
import { can, hasRole, type Session } from "@/lib/session";
import { loadPastClientInputs } from "../../pipeline/history";
import { listPrice, withOptionLines } from "../../quotes/options";

/* ------------------------------------------------------------ Who sees what */

export interface GlanceAccess {
  /** Leads, quotes and follow-ups: the sales area. */
  sales: boolean;
  /** The sales numbers (sold, close rate, average ticket, cost per customer) and the month's goal: the "Finance and metrics" area, for owners, admins and the office. */
  numbers: boolean;
  /** Money in and owed: the invoices area, for owners, admins and the office (as the old home page had it). */
  money: boolean;
  /** Changing the goals and ad spend: owners and admins with the numbers. */
  editTargets: boolean;
  /** Connecting a calendar (Settings → Calendars): owners and admins with the apps area, as the settings page has it. */
  connectCalendars: boolean;
}

/** Who sees which of the home page's money and sales parts, by the same areas as the rest of the app. */
export function glanceAccess(session: Pick<Session, "role" | "permissions">): GlanceAccess {
  const sales = hasRole(session, "admin", "office", "estimator") && can(session, "sales");
  // The numbers are worked out from the quotes, so they need the sales area too: someone with
  // "Finance and metrics" but not "Quotes and sales" would only ever see empty tiles.
  const numbers = sales && hasRole(session, "admin", "office") && can(session, "reports");
  return {
    sales,
    numbers,
    money: hasRole(session, "admin", "office") && can(session, "invoices"),
    editTargets: numbers && hasRole(session, "admin"),
    connectCalendars: hasRole(session, "admin") && can(session, "apps"),
  };
}

/** The office's home is the daily glance; the crew (crew leads, field crew) keep My day's home. */
export const seesGlance = (session: Pick<Session, "role">) => hasRole(session, "admin", "office", "estimator");

export const homeKey = (companyId: string, part: string, today: string) => ["home", companyId, part, today];

/** Instants for the start of a company day. */
const dayStart = (day: string, tz: string) => zonedTimeToUtc(day, "00:00", tz).toISOString();

const chunks = <T,>(list: readonly T[], size = 200): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

const lineTotal = (lines: ReadonlyArray<{ quantity: number | string; unit_price: number | string }> | null | undefined) =>
  Math.round((lines ?? []).reduce((s, l) => s + Number(l.quantity) * Number(l.unit_price), 0) * 100) / 100;

/* ------------------------------------------------------------ Schedule */

export interface ScheduleData {
  /** Today's to two weeks out, with `price` (a visit's own) for the booked figure. */
  visits: Array<ScheduleVisit & { price: number | null }>;
  events: CalendarItem[];
  /** A Google calendar for estimates is connected (Settings → Calendars); if not, the card says so (and offers to connect one to those who can). */
  calendarConnected: boolean;
}

export async function loadSchedule(companyId: string, tz: string, today: string, seesCalendars: boolean): Promise<ScheduleData> {
  const db = supabase();
  const last = addDays(today, 13);
  const tomorrow = addDays(today, 1);
  const [visits, crewMembers, sources, events] = await Promise.all([
    everyRow(() =>
      db
        .from("visits")
        .select("id, title, kind, status, scheduled_on, starts_at, ends_at, crew_id, job_id, price, crew:crews(name, color), assignees:visit_assignees(user_id), property:properties(city), job:jobs(title, client:clients(display_name), lines:job_line_items(name, quantity, unit_price)), request:requests(title, brand, client:clients(display_name))")
        .eq("company_id", companyId)
        .gte("scheduled_on", today)
        .lte("scheduled_on", last)
        .neq("status", "cancelled"),
    ),
    db.from("crew_members").select("crew_id, user_id").eq("company_id", companyId).then(unwrap),
    // Field crew don't see other calendars (calendar_sources' RLS); for them there's nothing to show.
    seesCalendars ? db.from("calendar_sources").select("id, name, color, enabled, app, crew_id, show_details, crew:crews(name)").eq("company_id", companyId).then(unwrap) : Promise.resolve([]),
    // Only events that take up time (a "free" event, a holiday, isn't an appointment).
    seesCalendars
      ? everyRow(() => db.from("calendar_events").select("id, source_id, title, starts_at, ends_at, all_day, starts_on, ends_on, location, url").eq("company_id", companyId).eq("busy", true).lte("starts_on", tomorrow).gte("ends_on", today))
      : Promise.resolve([]),
  ]);
  const crews = new Map<string, string[]>();
  for (const m of crewMembers) crews.set(m.crew_id, [...(crews.get(m.crew_id) ?? []), m.user_id]);
  const peopleOf = (v: (typeof visits)[number]) => (v.assignees.length ? v.assignees.map((a) => a.user_id) : v.crew_id ? crews.get(v.crew_id) ?? [] : []);
  const ids = [...new Set(visits.flatMap(peopleOf))];
  const todays = visits.filter((v) => v.scheduled_on === today).map((v) => v.id);
  const [profiles, clocks] = await Promise.all([
    ids.length ? db.from("profiles").select("user_id, full_name").in("user_id", ids).then(unwrap) : Promise.resolve([]),
    // Who is clocked in to today's visits right now. Someone who can't see time entries just doesn't get "Started" from them.
    todays.length
      ? db.from("time_entries").select("visit_id").eq("company_id", companyId).in("visit_id", todays).is("ended_at", null).then((r) => (r.error ? [] : r.data ?? []))
      : Promise.resolve([]),
  ]);
  const names = new Map(profiles.map((p) => [p.user_id, p.full_name || "Team member"]));
  const clockedIn = new Set(clocks.map((c) => c.visit_id));
  // The calendars shown: a crew's own calendar (any app) in its column, and the Google calendars not
  // tied to a crew as the estimate appointments. Calendars added with "show details" off store only
  // "Busy", so they're left out, and so are other apps' personal calendars (Outlook, Apple, files).
  const shown = new Map(sources.filter(isShownCalendar).map((s) => [s.id, s]));
  return {
    visits: visits.map((v) => {
      const brand: Brand = v.job ? brandOfWords(v.job.title, ...v.job.lines.map((l) => l.name)) : v.request ? requestBrand({ brand: v.request.brand, title: v.request.title }) : brandOfWords(v.title);
      return {
        id: v.id,
        title: v.title,
        client: v.job?.client?.display_name ?? v.request?.client?.display_name ?? null,
        town: v.property?.city ?? null,
        day: v.scheduled_on ?? (v.starts_at ? localDate(new Date(v.starts_at), tz) : today),
        startsAt: v.starts_at,
        endsAt: v.ends_at,
        status: v.status,
        kind: v.kind,
        crewId: v.crew_id,
        crewName: v.crew?.name ?? null,
        crewColor: v.crew?.color ?? null,
        people: peopleOf(v).map((id) => ({ id, name: names.get(id) ?? "Team member" })),
        clockedIn: clockedIn.has(v.id),
        brand,
        jobId: v.job_id,
        value: v.job ? lineTotal(v.job.lines) : null,
        price: v.price === null ? null : Number(v.price),
      };
    }),
    events: events
      .filter((e) => shown.has(e.source_id))
      .map((e) => ({ id: e.id, title: e.title, startsAt: e.starts_at, endsAt: e.ends_at, allDay: e.all_day, startsOn: e.starts_on, endsOn: e.ends_on, location: e.location, url: safeLink(e.url), calendar: shown.get(e.source_id)!.name, color: shown.get(e.source_id)!.color, crewId: shown.get(e.source_id)!.crew_id, crewName: shown.get(e.source_id)!.crew?.name ?? null })),
    calendarConnected: sources.some((s) => isShownCalendar(s) && !s.crew_id),
  };
}

/** Whether a connected calendar's events show on the home page (see loadSchedule). */
export const isShownCalendar = (s: { enabled: boolean; app: string; crew_id: string | null; show_details: boolean }) => s.enabled && s.show_details && (s.crew_id !== null || s.app === "google_calendar");

/** Only a web link opens from the home page (an event's link comes from someone else's calendar). */
export const safeLink = (url: string | null | undefined): string | null => (url && /^https:\/\//i.test(url) ? url : null);

/* ------------------------------------------------------------ Sales */

export interface SalesData {
  /** Every quote that might count: the last 13 months, everything still open. Not yet filtered by countsAsSale. */
  quotes: Array<FollowUpQuote & { draft: boolean }>;
  /** Every win ever (lighter), for "new customer": whose first win is this month. */
  wins: FollowUpQuote[];
  leads: Lead[];
  /** Leads that came in today, of any status. */
  newToday: Lead[];
  /** When texts, emails and calls went out to each lead's client, in the last 14 days. */
  contacts: Map<string, string[]>;
}

const QUOTE_FIELDS = "id, client_id, status, brand, total, tax_rate, discount_amount, promo:promo_codes(kind, value), options:quote_options!quote_options_quote_fkey(id), created_at, sent_at, approved_at, converted_at, source_id, client:clients(display_name, lead_source), services:quote_line_items(name)";

export async function loadSales(companyId: string, tz: string, today: string): Promise<SalesData> {
  const db = supabase();
  // The 13 months the tiles compare (this month against the same month last year) and the 60 days of close rates.
  const from = [addMonths(today, -12), addDays(today, -59)].sort()[0]!;
  const since = `"${dayStart(from, tz)}"`;
  const quotes = () => db.from("quotes").select(QUOTE_FIELDS).eq("company_id", companyId).eq("is_template", false).neq("status", "archived");
  const [recent, open, wins, leads, newToday] = await Promise.all([
    everyRow(() => quotes().or(`sent_at.gte.${since},approved_at.gte.${since},converted_at.gte.${since},created_at.gte.${since}`)),
    everyRow(() => quotes().in("status", ["draft", "sent", "changes_requested"])),
    everyRow(() => db.from("quotes").select("id, client_id, status, brand, total, created_at, sent_at, approved_at, converted_at, source_id").eq("company_id", companyId).eq("is_template", false).in("status", ["approved", "converted"])),
    everyRow(() => db.from("requests").select("id, client_id, title, status, stage, brand, created_at").eq("company_id", companyId).in("status", OPEN_LEAD)),
    everyRow(() => db.from("requests").select("id, client_id, title, status, stage, brand, created_at").eq("company_id", companyId).gte("created_at", dayStart(today, tz))),
  ]);
  const byId = new Map([...recent, ...open].map((q) => [q.id, q]));
  const priced = await withOptionLines([...byId.values()]);
  const rows = priced.map((q) => ({
    id: q.id,
    clientId: q.client_id,
    status: q.status,
    value: listPrice(q).amount,
    brand: quoteBrand({ brand: q.brand, lines: q.services }),
    sourceId: q.source_id,
    createdAt: q.created_at,
    sentAt: q.sent_at,
    approvedAt: q.approved_at,
    convertedAt: q.converted_at,
    client: q.client?.display_name ?? "",
    source: q.client?.lead_source || null,
    deal: isDealQuote(q.source_id),
    draft: q.status === "draft",
  }));
  const brands = new Map(rows.map((r) => [r.id, r.brand]));
  // Which open leads have a quote started (any status).
  const openIds = leads.map((l) => l.id);
  const quoted = new Set<string>();
  for (const part of chunks(openIds)) for (const r of unwrap(await db.from("quotes").select("request_id").eq("company_id", companyId).in("request_id", part))) if (r.request_id) quoted.add(r.request_id);
  const asLead = (r: (typeof leads)[number]): Lead => ({ id: r.id, clientId: r.client_id, createdAt: r.created_at, status: r.status, stage: r.stage, brand: requestBrand({ brand: r.brand, title: r.title }), quoted: quoted.has(r.id) });
  // Texts, emails and calls out to the clients of new leads from the last 14 days.
  const fresh = [...new Set(leads.filter((l) => l.status === "new" && Date.parse(l.created_at) >= Date.now() - 14 * 86_400_000).map((l) => l.client_id))];
  const contacts = new Map<string, string[]>();
  const sinceContact = new Date(Date.now() - 15 * 86_400_000).toISOString();
  for (const part of chunks(fresh)) {
    const sent = await everyRow(() => db.from("messages").select("id, client_id, created_at").eq("company_id", companyId).eq("direction", "out").in("channel", ["sms", "email", "call"]).gte("created_at", sinceContact).in("client_id", part));
    for (const m of sent) if (m.client_id) contacts.set(m.client_id, [...(contacts.get(m.client_id) ?? []), m.created_at]);
  }
  return {
    quotes: rows,
    wins: wins.map((q) => ({ id: q.id, clientId: q.client_id, status: q.status, value: Number(q.total), brand: brands.get(q.id) ?? (q.brand === "lights" ? "lights" : "washing"), sourceId: q.source_id, createdAt: q.created_at, sentAt: q.sent_at, approvedAt: q.approved_at, convertedAt: q.converted_at, client: "", source: null, deal: isDealQuote(q.source_id) })),
    leads: leads.map(asLead),
    newToday: newToday.map(asLead),
    contacts,
  };
}

/* ------------------------------------------------------------ Money */

export interface MoneyData {
  invoices: OwedInvoice[];
  payments: Array<{ amount: number; brand: Brand }>;
}

export async function loadMoney(companyId: string, tz: string, today: string): Promise<MoneyData> {
  const db = supabase();
  const [invoices, payments] = await Promise.all([
    everyRow(() => db.from("invoices").select("id, number, kind, due_on, balance_due, subject, client:clients(display_name), job:jobs(title, lines:job_line_items(name))").eq("company_id", companyId).in("status", ["sent", "partially_paid", "overdue"]).gt("balance_due", 0)),
    everyRow(() => db.from("payments").select("id, amount, invoice:invoices(subject, job:jobs(title, lines:job_line_items(name)))").eq("company_id", companyId).gte("received_at", dayStart(today, tz))),
  ]);
  const brandOf = (subject: string | null | undefined, job: { title: string; lines: Array<{ name: string }> } | null | undefined) => (job ? brandOfWords(job.title, ...job.lines.map((l) => l.name)) : brandOfWords(subject));
  return {
    invoices: invoices.map((i) => ({ id: i.id, number: i.number, kind: i.kind, client: i.client?.display_name ?? "", dueOn: i.due_on, balance: Number(i.balance_due), brand: brandOf(i.subject, i.job) })),
    payments: payments.map((p) => ({ amount: Number(p.amount), brand: brandOf(p.invoice?.subject, p.invoice?.job) })),
  };
}

/* ------------------------------------------------------------ Goals and ad spend */

export interface TargetsData {
  goals: Array<{ month: string; brand: string; amount: number }>;
  spend: Array<{ month: string; brand: string; amount: number }>;
}

export async function loadTargets(companyId: string, today: string): Promise<TargetsData> {
  const months = [addMonths(today, 0), addMonths(today, -1)];
  const db = supabase();
  const [goals, spend] = await Promise.all([
    db.from("sales_goals").select("month, brand, amount").eq("company_id", companyId).in("month", months).then(unwrap),
    db.from("marketing_spend").select("month, brand, amount").eq("company_id", companyId).in("month", months).then(unwrap),
  ]);
  const num = <T extends { amount: number | string }>(r: T) => ({ ...r, amount: Number(r.amount) });
  return { goals: goals.map(num), spend: spend.map(num) };
}

/** Saves one month's goal for a brand (an empty one clears it). Owners and admins (the database says so too). */
export async function saveGoal(companyId: string, month: string, brand: Brand, amount: number | null) {
  const db = supabase();
  if (amount === null) unwrap(await db.from("sales_goals").delete().eq("company_id", companyId).eq("month", month).eq("brand", brand));
  else unwrap(await db.from("sales_goals").upsert({ company_id: companyId, month, brand, amount }));
}

/* ------------------------------------------------------------ History: rebook and first jobs */

export interface HistoryData {
  /** How many past clients are due to be booked again, per brand (the sales board's Rebook column). */
  rebook: Record<Brand, number>;
  /** Each client's first finished job (company day), so someone who was a customer before isn't a "new customer". */
  firstJob: Map<string, string>;
}

export async function loadHistory(companyId: string, tz: string, today: string): Promise<HistoryData> {
  const { done, quotes, busy } = await loadPastClientInputs(companyId, tz);
  const rebook = {} as Record<Brand, number>;
  for (const brand of BRANDS) rebook[brand] = pastClients({ jobs: done, quotes, busy, today, brand }).rebook.length;
  const firstJob = new Map<string, string>();
  for (const j of done) {
    if (!j.doneOn) continue;
    const had = firstJob.get(j.clientId);
    if (!had || j.doneOn < had) firstJob.set(j.clientId, j.doneOn);
  }
  return { rebook, firstJob };
}

/* ------------------------------------------------------------ Layout */

export interface HomePrefs {
  layout: HomeLayout;
  brand: BrandChoice;
}
export const DEFAULT_PREFS: HomePrefs = { layout: DEFAULT_LAYOUT, brand: "both" };

export async function loadPrefs(companyId: string, userId: string): Promise<HomePrefs> {
  const rows = unwrap(await supabase().from("home_layouts").select("layout, brand").eq("company_id", companyId).eq("user_id", userId));
  const row = rows[0];
  return row ? { layout: readLayout(row.layout), brand: isBrandChoice(row.brand) ? row.brand : "both" } : DEFAULT_PREFS;
}

/** The one write the layout makes, apart from the screen so it is tested: the person's own row, upserted. */
export interface PrefsDb {
  from(table: "home_layouts"): {
    upsert(row: { company_id: string; user_id: string; layout: Json; brand: string }): PromiseLike<{ error: { message: string } | null }>;
  };
}

export async function savePrefs(db: PrefsDb, companyId: string, userId: string, prefs: HomePrefs) {
  const { error } = await db.from("home_layouts").upsert({ company_id: companyId, user_id: userId, layout: { order: prefs.layout.order, hidden: prefs.layout.hidden }, brand: prefs.brand });
  if (error) throw new Error(error.message);
}

/**
 * Back to the usual layout, keeping the brand switch where it is. Saved as no layout at all ({}),
 * so cards added to the usual layout later reach this person too.
 */
export async function resetPrefs(db: PrefsDb, companyId: string, userId: string, brand: BrandChoice) {
  const { error } = await db.from("home_layouts").upsert({ company_id: companyId, user_id: userId, layout: {}, brand });
  if (error) throw new Error(error.message);
}

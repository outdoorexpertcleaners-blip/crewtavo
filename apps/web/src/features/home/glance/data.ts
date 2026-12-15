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
 *   * accepted: the app's own approved quotes, and those made into jobs, with each one's job (still
 *     open, a visit booked?) and whether its deposit is paid, for the Accepted card;
 *   * layout: this person's card order, hidden cards and brand switch.
 * The sums are core homeDashboard.ts's. Long lists are read a page at a time (lib/paging everyRow).
 * Everything is the business's own day in its time zone.
 */
import { BRANDS, quoteBrand, requestBrand, type Brand } from "@crewtavo/core/pipeline";
import { addMonths, appAccepted, brandOfWords, DEFAULT_LAYOUT, depositState, IMPORTED_QUOTE_PREFIXES, isBrandChoice, OPEN_LEAD, readLayout, type AcceptedQuote, type BrandChoice, type CalendarItem, type FollowUpQuote, type HomeLayout, type Lead, type OwedInvoice, type ScheduleVisit } from "@crewtavo/core/homeDashboard";
import { isDealQuote, pastClients } from "@crewtavo/core/salesDates";
import { addDays, localDate, zonedTimeToUtc } from "@crewtavo/core/time";
import type { Json } from "@crewtavo/core/database";
import { lastWeekOf, weekOf, type WorkEntry, type WorkJob, type WorkVisit } from "@crewtavo/core/crewHours";
import { billsByVisit, monthlyPlan, visitDay } from "@crewtavo/core/jobBilling";
import { CREDIT_LOOKBACK_DAYS, latestJobCrew, type CreditReview, type CrewVisit, type ReviewSource } from "@crewtavo/core/reviewCredits";
import { api, supabase, unwrap } from "@/lib/api";
import { formatMoney, formatMoneyCents } from "@/lib/format";
import { everyRow, firstRows } from "@/lib/paging";
import { can, hasRole, type Session } from "@/lib/session";
import { loadPastClientInputs } from "../../pipeline/history";
import { listPrice, withOptionLines } from "../../quotes/options";

/* ------------------------------------------------------------ Who sees what */

export interface GlanceAccess {
  /** Leads, quotes and follow-ups: the sales area. */
  sales: boolean;
  /**
   * The money tiles (sold against the goal, close rate, average ticket, cost per customer, the
   * This month cards): owners and admins with "Finance and metrics" (Will, Dec 2026: money on the
   * home page is the owner's and admins' only, not the office's).
   */
  numbers: boolean;
  /** Money in and owed (Collected today, Money owed): owners and admins with the invoices area. */
  money: boolean;
  /** Changing the goals and ad spend: owners and admins with the numbers. */
  editTargets: boolean;
  /** Connecting a calendar (Settings → Calendars): owners and admins with the apps area, as the settings page has it. */
  connectCalendars: boolean;
  /** Revenue per crew-hour: owners and admins with "Finance and metrics" (it's money, and the crew's clock). */
  crewHours: boolean;
  /** The Weekly reviews card: everyone on the office side (owners, admins, office, estimators). */
  reviews: boolean;
  /** Logging a review and changing who earned one: owners, admins and the office (as the database has it). */
  logReviews: boolean;
}

/** Who sees which of the home page's money and sales parts, by the same areas as the rest of the app. */
export function glanceAccess(session: Pick<Session, "role" | "permissions">): GlanceAccess {
  const sales = hasRole(session, "admin", "office", "estimator") && can(session, "sales");
  const owners = hasRole(session, "admin");
  // The numbers are worked out from the quotes, so they need the sales area too: someone with
  // "Finance and metrics" but not "Quotes and sales" would only ever see empty tiles.
  const numbers = sales && owners && can(session, "reports");
  return {
    sales,
    numbers,
    money: owners && can(session, "invoices"),
    editTargets: numbers,
    connectCalendars: owners && can(session, "apps"),
    crewHours: owners && can(session, "reports"),
    reviews: hasRole(session, "admin", "office", "estimator"),
    logReviews: hasRole(session, "admin", "office"),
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

/* ------------------------------------------------------------ Accepted */

export type AcceptedData = AcceptedQuote[];

/**
 * The quote list's filter for the Accepted card: the app's own quotes (no source_id, or one that
 * isn't Customer Factor's or GoHighLevel's), and an imported one only if it was approved in the app
 * since (it then has an approval record). The 767 approved CF estimates never leave the database.
 */
export const ACCEPTED_FILTER = `source_id.is.null,and(${IMPORTED_QUOTE_PREFIXES.map((p) => `source_id.not.like."${p}*"`).join(",")}),approval.not.is.null`;

/**
 * The most accepted quotes the card reads, newest first: a cap on the database read, so a filter
 * that misbehaves can't download the whole import. Far more than the app's own quotes that can still
 * need the office (those made into jobs long since have their visits booked).
 */
export const ACCEPTED_MOST = 500;

/**
 * Every approved quote, and every quote made into a job, of the app's own (ACCEPTED_FILTER), up to
 * ACCEPTED_MOST of the newest, with the job made from each (still open? a visit booked?) and whether
 * its deposit is in. Which still need the office is core acceptedQuotes'.
 */
export async function loadAccepted(companyId: string): Promise<AcceptedData> {
  const db = supabase();
  const { rows: read } = await firstRows(
    () =>
      db
        .from("quotes")
        // approval->total only says the quote has an approval record, without reading the signature.
        .select("id, number, title, status, total, brand, created_at, approved_at, converted_at, source_id, change_order_for, client_id, deposit_amount, deposit_invoice_id, signed:approval->total, client:clients(display_name), services:quote_line_items(name)")
        .eq("company_id", companyId)
        .eq("is_template", false)
        .in("status", ["approved", "converted"])
        .or(ACCEPTED_FILTER),
    ACCEPTED_MOST,
    { order: [{ column: "approved_at", ascending: false, nullsFirst: false }, { column: "converted_at", ascending: false, nullsFirst: false }, { column: "created_at", ascending: false }] },
  );
  // The same rule again on what came back (core appAccepted), before any job or invoice is looked
  // up: should the filter let imported quotes through, they're dropped here and never reach the card.
  const quotes = appAccepted(read.map((q) => ({ ...q, sourceId: q.source_id, signedInApp: q.signed !== null && q.signed !== undefined })));
  const converted = quotes.filter((q) => q.status === "converted").map((q) => q.id);
  const deposits = [...new Set(quotes.map((q) => q.deposit_invoice_id).filter((id): id is string => Boolean(id)))];
  const jobs = new Map<string, { id: string; number: number | null; open: boolean; scheduled: boolean }>();
  for (const part of chunks(converted)) {
    const rows = await everyRow(() => db.from("jobs").select("id, number, status, quote_id, created_at, visits(status)").eq("company_id", companyId).in("quote_id", part));
    // The first job made from a quote is the one; a later one (made again by hand) doesn't hide it.
    for (const j of [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      if (!j.quote_id || jobs.has(j.quote_id)) continue;
      jobs.set(j.quote_id, { id: j.id, number: j.number, open: j.status === "active", scheduled: j.visits.some((v) => BOOKED.includes(v.status)) });
    }
  }
  const invoices = new Map<string, { status: string; total: number; balance_due: number }>();
  for (const part of chunks(deposits)) {
    for (const i of unwrap(await db.from("invoices").select("id, status, total, balance_due").eq("company_id", companyId).in("id", part))) invoices.set(i.id, { status: i.status, total: Number(i.total), balance_due: Number(i.balance_due) });
  }
  return quotes.map((q) => ({
    id: q.id,
    number: q.number,
    title: q.title,
    client: q.client?.display_name ?? "",
    clientId: q.client_id,
    value: Number(q.total),
    brand: quoteBrand({ brand: q.brand, lines: q.services }),
    status: q.status,
    acceptedAt: q.approved_at ?? q.converted_at ?? q.created_at,
    sourceId: q.source_id,
    signedInApp: q.signedInApp,
    changeOrder: q.change_order_for !== null,
    job: jobs.get(q.id) ?? null,
    // Invoices are the owner's and the office's with the invoices area: for anyone else a deposit
    // invoice reads as nothing, so the card says nothing about it rather than "not paid".
    deposit: q.deposit_invoice_id && !invoices.has(q.deposit_invoice_id) ? "none" : depositState(q.deposit_invoice_id ? invoices.get(q.deposit_invoice_id) : null, Number(q.deposit_amount)),
  }));
}

/** A visit that's on the calendar (or done): anything but one still to be scheduled, or cancelled. */
const BOOKED = ["scheduled", "en_route", "in_progress", "completed"];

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

/* ------------------------------------------------------------ Revenue per crew-hour */

export interface CrewHoursData {
  /** The finished job visits of this week and last, and every other visit of their jobs (to split a job's total). Core leaves out the archived jobs'. */
  visits: WorkVisit[];
  jobs: WorkJob[];
  /** The clock's entries on those visits, and on those jobs with no visit. */
  entries: WorkEntry[];
}

const VISIT_FIELDS = "id, job_id, title, scheduled_on, completed_at, status, kind, price";

/** Last week and this week's finished work and the clock time on it (core crewHours.ts adds it up). */
export async function loadCrewHours(companyId: string, tz: string, today: string): Promise<CrewHoursData> {
  const db = supabase();
  const from = lastWeekOf(today).from;
  const to = weekOf(today).to;
  const [dated, undated] = await Promise.all([
    everyRow(() => db.from("visits").select(VISIT_FIELDS).eq("company_id", companyId).eq("status", "completed").eq("kind", "job").gte("scheduled_on", from).lte("scheduled_on", to)),
    // A visit never given a day counts on the day it was finished (jobBilling.ts visitDay).
    everyRow(() => db.from("visits").select(VISIT_FIELDS).eq("company_id", companyId).eq("status", "completed").eq("kind", "job").is("scheduled_on", null).gte("completed_at", dayStart(from, tz)).lt("completed_at", dayStart(addDays(to, 1), tz))),
  ]);
  const done = [...dated, ...undated];
  const jobIds = [...new Set(done.map((v) => v.job_id).filter((id): id is string => Boolean(id)))];
  const doneIds = done.map((v) => v.id);
  const jobs: Array<{ id: string; title: string; kind: string; status: string; billing_mode: string; pricing: string | null; invoice_schedule: string | null; invoice_day: number | null; lines: Array<{ name: string; quantity: number; unit_price: number }> }> = [];
  const siblings: typeof done = [];
  const entries: Array<{ visit_id: string | null; job_id: string | null; user_id: string; started_at: string; ended_at: string | null; category: string }> = [];
  for (const part of chunks(jobIds)) {
    const [j, v] = await Promise.all([
      db.from("jobs").select("id, title, kind, status, billing_mode, pricing, invoice_schedule, invoice_day, lines:job_line_items(name, quantity, unit_price)").eq("company_id", companyId).in("id", part).then(unwrap),
      everyRow(() => db.from("visits").select(VISIT_FIELDS).eq("company_id", companyId).in("job_id", part).neq("status", "cancelled")),
    ]);
    jobs.push(...j);
    siblings.push(...v);
  }
  // Clock time on no visit in these two weeks: the brand clock (washing or lights all day, which
  // only remembers the day's first job) and the older clock with only the job. Core sets the brand
  // clock's time against the brand's finished visits that day, the older clock's against its job's.
  entries.push(
    ...(await everyRow(() =>
      db.from("time_entries").select("visit_id, job_id, user_id, started_at, ended_at, category").eq("company_id", companyId).is("visit_id", null).not("category", "in", "(drive,break)").gte("started_at", dayStart(from, tz)).lt("started_at", dayStart(addDays(to, 1), tz)),
    )),
  );
  for (const part of chunks(doneIds)) entries.push(...(await everyRow(() => db.from("time_entries").select("visit_id, job_id, user_id, started_at, ended_at, category").eq("company_id", companyId).in("visit_id", part))));
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const brandOf = (v: (typeof done)[number]) => {
    const job = v.job_id ? jobOf.get(v.job_id) : undefined;
    return job ? brandOfWords(job.title, ...job.lines.map((l) => l.name)) : brandOfWords(v.title);
  };
  const visits = new Map([...siblings, ...done].map((v) => [v.id, v]));
  return {
    visits: [...visits.values()].map((v) => ({ id: v.id, jobId: v.job_id, day: visitDay(v, tz), status: v.status, kind: v.kind, price: v.price === null ? null : Number(v.price), brand: brandOf(v) })),
    jobs: jobs.map((j) => ({ id: j.id, total: lineTotal(j.lines), perVisit: billsByVisit(j), monthly: monthlyPlan(j), archived: j.status === "archived" })),
    entries: entries.map((e) => ({ visitId: e.visit_id, jobId: e.job_id, userId: e.user_id, startedAt: e.started_at, endedAt: e.ended_at, category: e.category })),
  };
}

/* ------------------------------------------------------------ Weekly reviews */

export interface TeamPerson {
  userId: string;
  name: string;
  active: boolean;
  role: string;
}

export interface ReviewsData {
  /** The last 8 weeks' reviews, both kinds (review_board). */
  reviews: CreditReview[];
  /** The team, for names and "Who earned it". */
  team: TeamPerson[];
}

/** The first day of the 8 weeks the card's chart shows. */
export const reviewsSince = (today: string) => addDays(weekOf(today).from, -49);

export async function loadReviews(companyId: string, today: string): Promise<ReviewsData> {
  const [rows, team] = await Promise.all([
    supabase().rpc("review_board", { p_company: companyId, p_from: reviewsSince(today), p_to: weekOf(today).to }).then(unwrap),
    api.get<Array<{ user_id: string; role: string; active: boolean; profile: { full_name: string } | null }>>("/team"),
  ]);
  return {
    reviews: rows.map((r) => ({
      kind: r.kind === "google" ? "google" : "logged",
      id: r.id,
      day: r.reviewed_on,
      rating: r.rating,
      reviewer: r.reviewer,
      clientId: r.client_id,
      clientName: r.client_name,
      text: r.comment,
      source: r.source,
      credited: r.credited ?? [],
      auto: r.auto,
    })),
    team: team.map((m) => ({ userId: m.user_id, name: m.profile?.full_name || "Team member", active: m.active, role: m.role })),
  };
}

/**
 * "Who earned it", the usual guess: everyone who worked the customer's latest job with a visit
 * finished or under way in the 60 days up to `onDay` (core reviewCredits.ts latestJobCrew). Empty
 * when there's no such job. Read as the person logging the review (the office sees visits, crews
 * and the clock).
 */
export async function loadReviewCrew(companyId: string, tz: string, clientId: string, onDay: string): Promise<string[]> {
  const db = supabase();
  const jobs = await everyRow(() => db.from("jobs").select("id").eq("company_id", companyId).eq("client_id", clientId));
  if (!jobs.length) return [];
  const since = addDays(onDay, -CREDIT_LOOKBACK_DAYS);
  // Every page of every job's worked visits in the window, so a long-standing customer's newest
  // visit is never cut off.
  const visits: Array<{ id: string; job_id: string | null; scheduled_on: string | null; completed_at: string | null; status: string; kind: string; crew_id: string | null; assignees: Array<{ user_id: string }> }> = [];
  for (const part of chunks(jobs.map((j) => j.id)))
    visits.push(
      ...(await everyRow(() =>
        db.from("visits").select("id, job_id, scheduled_on, completed_at, status, kind, crew_id, assignees:visit_assignees(user_id)").eq("company_id", companyId).in("job_id", part).in("status", ["completed", "in_progress"]).or(`scheduled_on.gte.${since},scheduled_on.is.null`),
      )),
    );
  if (!visits.length) return [];
  const crewIds = [...new Set(visits.map((v) => v.crew_id).filter((id): id is string => Boolean(id)))];
  const crewMembers: Array<{ crew_id: string; user_id: string }> = [];
  const clocks: Array<{ visit_id: string | null; user_id: string }> = [];
  for (const part of chunks(crewIds)) crewMembers.push(...(await everyRow(() => db.from("crew_members").select("crew_id, user_id").eq("company_id", companyId).in("crew_id", part), { key: ["crew_id", "user_id"] })));
  // Who clocked in only adds to the guess: if the clock can't be read, the visits' people still are.
  try {
    for (const part of chunks(visits.map((v) => v.id))) clocks.push(...(await everyRow(() => db.from("time_entries").select("visit_id, user_id").eq("company_id", companyId).in("visit_id", part))));
  } catch {
    clocks.length = 0;
  }
  const crews = new Map<string, string[]>();
  for (const m of crewMembers) crews.set(m.crew_id, [...(crews.get(m.crew_id) ?? []), m.user_id]);
  const rows: CrewVisit[] = visits.map((v) => ({ id: v.id, jobId: v.job_id, day: visitDay(v, tz), status: v.status, kind: v.kind, crewId: v.crew_id, assignees: v.assignees.map((a) => a.user_id) }));
  return latestJobCrew({ visits: rows, crews, clocked: clocks.map((c) => ({ visitId: c.visit_id, userId: c.user_id })), onDay })?.userIds ?? [];
}

export interface LoggedReview {
  day: string;
  rating: number;
  clientId: string | null;
  reviewer: string;
  text: string;
  source: ReviewSource;
  earnedBy: string[];
}

/**
 * Saves a review typed in, then who earned it (owners, admins and the office: the database says so
 * too). Two steps, so `savedId` is the review when the first already went through on an earlier
 * try: then only who earned it is saved, and the review is never logged twice. `onSaved` hears the
 * new review's id as soon as it's saved, before who earned it is.
 */
export async function logReview(companyId: string, review: LoggedReview, savedId?: string | null, onSaved?: (id: string) => void): Promise<string> {
  const db = supabase();
  const id =
    savedId ??
    unwrap(
      await db.from("logged_reviews").insert({ company_id: companyId, reviewed_on: review.day, rating: review.rating, client_id: review.clientId, reviewer_name: review.reviewer.trim(), comment: review.text.trim() || null, source: review.source }).select("id").single(),
    ).id;
  if (!savedId) onSaved?.(id);
  // On a retry, always set who earned it (even nobody), so it ends up as ticked now.
  if (review.earnedBy.length || savedId) await setReviewCredits(companyId, "logged", id, review.earnedBy);
  return id;
}

/** Who earned a review now: everyone at once (set_review_credits). None clears it. */
export async function setReviewCredits(companyId: string, kind: "logged" | "google", reviewId: string, userIds: readonly string[]) {
  unwrap(await supabase().rpc("set_review_credits", { p_company: companyId, p_kind: kind, p_review: reviewId, p_users: [...userIds] }));
}

/** "$10", or "$12.50" for a bonus with cents. */
export const bonusMoney = (n: number) => (Number.isInteger(n) ? formatMoney(n) : formatMoneyCents(n));

/** The crew's own reviews in a range of days (their home page's line): their credits there. */
export async function loadOwnCredits(companyId: string, userId: string, from: string, to: string) {
  const rows = unwrap(await supabase().from("review_credits").select("user_id, reviewed_on").eq("company_id", companyId).eq("user_id", userId).gte("reviewed_on", from).lte("reviewed_on", to));
  return rows.map((r) => ({ userId: r.user_id, day: r.reviewed_on }));
}

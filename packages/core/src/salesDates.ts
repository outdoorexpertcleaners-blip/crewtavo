/**
 * The dates the sales side goes by: when things really happened, not when a record was last saved.
 *
 * Records brought in from Customer Factor and GoHighLevel (cfGhlImport.ts) were all saved on the
 * night of the import, so their updated_at says nothing about the business. The import keeps the
 * real dates instead: a quote's created_at, sent_at and approved_at are the CF estimate's day (for
 * a GoHighLevel deal, the day the deal was made, as GoHighLevel's own date filter has it), a
 * job's created_at and its visit's completed_at are the day CF says it was done, a request's
 * created_at is the day the GHL lead came in, and a client's created_at is the day CF added them.
 * The app's own records keep theirs as they happen. This file picks the right one for each case:
 *   * the date ranges the sales board and the quotes and clients lists filter by (listRange);
 *   * the date a card on the sales board stands for, by its stage (cardDate);
 *   * which past clients are loyal repeat clients and which are due to be booked again (pastClients);
 *   * a lead source the business can trust: GoHighLevel started tracking them on June 1, 2026, so
 *     anyone who came in before then shows "Before tracking" (trackedSource);
 *   * which quotes are sales (countsAsSale): from June 1, 2026 GoHighLevel's deals are, and Customer
 *     Factor's estimates from then on aren't counted again; and which quotes stand for a deal
 *     (isDealQuote), which the quotes lists leave out.
 */
import type { PipelineStage } from "./pipeline";
import { proposalBrand, type ProposalBrand } from "./proposal";
import { addDays, localDate, zonedTimeToUtc } from "./time";

/** The day GoHighLevel started tracking where leads came from. */
export const TRACKING_STARTED = "2026-06-01";
/** What a lead source says for someone who came in before TRACKING_STARTED. */
export const BEFORE_TRACKING = "Before tracking";

export const LIST_RANGES = [
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "90d", label: "Last 90 days" },
  { key: "since_tracking", label: "Since June 1, 2026" },
  { key: "year", label: "This year" },
  { key: "all", label: "All time" },
] as const;
export type ListRangeKey = (typeof LIST_RANGES)[number]["key"];

export const isListRangeKey = (value: unknown): value is ListRangeKey => LIST_RANGES.some((r) => r.key === value);

export interface ListRange {
  key: ListRangeKey;
  label: string;
  /** The first day in it (YYYY-MM-DD, the company's), or null for all time. */
  from: string | null;
  /** The last day in it: today. */
  to: string;
  /** The same window as instants, [start, end); null where it's open (all time has neither). */
  start: string | null;
  end: string | null;
}

/**
 * A range of days up to today in the company's time zone (`today` is its date there). A week starts
 * on Monday. "Since June 1" starts on TRACKING_STARTED (or today, before then).
 */
export function listRange(key: ListRangeKey, today: string, tz: string): ListRange {
  let from: string | null;
  switch (key) {
    case "week": {
      const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
      from = addDays(today, -((weekday + 6) % 7));
      break;
    }
    case "month":
      from = `${today.slice(0, 7)}-01`;
      break;
    case "90d":
      from = addDays(today, -89);
      break;
    case "since_tracking":
      from = today < TRACKING_STARTED ? today : TRACKING_STARTED;
      break;
    case "year":
      from = `${today.slice(0, 4)}-01-01`;
      break;
    default:
      from = null;
  }
  return {
    key,
    label: LIST_RANGES.find((r) => r.key === key)!.label,
    from,
    to: today,
    start: from ? zonedTimeToUtc(from, "00:00", tz).toISOString() : null,
    end: from ? zonedTimeToUtc(addDays(today, 1), "00:00", tz).toISOString() : null,
  };
}

/* ------------------------------------------------------------ Which quotes are sales */

/** The time zone the business runs on, for a date with none given. */
export const BUSINESS_TIME_ZONE = "America/New_York";

/** What a quote made from a GoHighLevel deal has as its source_id: "ghl:deal:<deal id>". */
export const DEAL_QUOTE_PREFIX = "ghl:deal:";
/** What a quote made from a Customer Factor estimate has as its source_id: "cf:est:<CF ID>:<day>". */
export const CF_ESTIMATE_PREFIX = "cf:est:";

/**
 * Whether a quote stands for a GoHighLevel deal (cfGhlImport.ts): the deal's value as one line, so
 * the sales numbers match GoHighLevel's. It isn't a quote anyone opens as a document: the quotes
 * lists leave it out.
 */
export const isDealQuote = (sourceId: string | null | undefined): boolean => Boolean(sourceId?.startsWith(DEAL_QUOTE_PREFIX));

/**
 * A database filter (PostgREST "or") that leaves deal quotes out of a list of quotes. A quote with no
 * source_id is the app's own, so "not like" alone (which leaves those out too) won't do.
 */
export const NOT_A_DEAL_QUOTE = `source_id.is.null,source_id.not.like."${DEAL_QUOTE_PREFIX}*"`;

/**
 * Whether a quote counts in the sales numbers (the sales board, Metrics, Finance). Since GoHighLevel
 * started tracking on June 1, 2026 (TRACKING_STARTED), GoHighLevel's deals are the sales record: the
 * Customer Factor estimates from that day on are the same sales again, so they don't count (they're
 * still on the quotes lists, as Customer Factor's records). Everything else counts: CF's estimates
 * from before June 1, the deals, and every quote made in the app. A quote's day is the day it was
 * sent, else the day it was started, in the business's time zone.
 */
export function countsAsSale(q: { source_id?: string | null; sent_at?: string | null; created_at: string }, tz: string = BUSINESS_TIME_ZONE): boolean {
  if (!q.source_id?.startsWith(CF_ESTIMATE_PREFIX)) return true;
  const at = q.sent_at ?? q.created_at;
  return Date.parse(at) < zonedTimeToUtc(TRACKING_STARTED, "00:00", tz).getTime();
}

/** Whether an instant falls in the range. Something with no date is only in "All time". */
export function inListRange(at: string | null | undefined, range: Pick<ListRange, "start" | "end">): boolean {
  if (!range.start && !range.end) return true;
  if (!at) return false;
  const t = Date.parse(at);
  return (!range.start || t >= Date.parse(range.start)) && (!range.end || t < Date.parse(range.end));
}

/* ------------------------------------------------------------ Cards on the sales board */

export interface CardDateInput {
  kind: "request" | "quote";
  stage: PipelineStage;
  created_at: string;
  updated_at: string;
  sent_at?: string | null;
  approved_at?: string | null;
  converted_at?: string | null;
  /** Where it was brought in from ("cf:…"); null for the app's own. */
  source_id?: string | null;
  /** For a quote that became a job: when the job's last visit was done. */
  done_at?: string | null;
}

/**
 * The date a card on the sales board stands for, and the word that goes before it ("Sent Nov 3"):
 *   * a lead (a request): the day it came in (for one from GoHighLevel, the lead's own date);
 *   * a quote still being priced: the day it was started;
 *   * Quote Sent: the day it was sent;
 *   * Closed-Won: the day it was approved (else when it became a job, else sent);
 *   * Job Completed: the day the job's last visit was done;
 *   * Closed-Lost: there's no "lost on" date kept, so the app's own lost quotes go by when they were
 *     last changed (marking it lost), and Customer Factor's by the estimate's day: its declined date
 *     isn't in the files, and the import date would put every one of them in the last few days.
 */
export function cardDate(c: CardDateInput): { at: string; word: string } {
  if (c.kind === "request") return { at: c.created_at, word: "Came in" };
  switch (c.stage) {
    case "quote_sent":
      return { at: c.sent_at ?? c.created_at, word: "Sent" };
    case "won":
      return { at: c.approved_at ?? c.converted_at ?? c.sent_at ?? c.created_at, word: "Won" };
    case "completed":
      return { at: c.done_at ?? c.converted_at ?? c.approved_at ?? c.created_at, word: "Done" };
    case "lost":
      return { at: c.source_id ? (c.sent_at ?? c.created_at) : c.updated_at, word: "Lost" };
    default:
      return { at: c.created_at, word: "Started" };
  }
}

/**
 * The cards of a column split into those dated in the range (shown) and the rest (`older`: before it,
 * as the range always ends today). Open quotes that are older are summarized under Quote Sent rather
 * than dropped, as they still wait for an answer.
 */
export function splitByRange<T>(items: readonly T[], dateOf: (item: T) => string, range: Pick<ListRange, "start" | "end">): { shown: T[]; older: T[] } {
  const shown: T[] = [];
  const older: T[] = [];
  for (const item of items) (inListRange(dateOf(item), range) ? shown : older).push(item);
  return { shown, older };
}

/* ------------------------------------------------------------ Repeat and rebook */

/** One finished job, on the day it was done (the company's date). */
export interface DoneJob {
  clientId: string;
  client: string;
  jobId: string;
  title: string;
  /** YYYY-MM-DD */
  doneOn: string;
  total: number;
  services: readonly string[];
}

/** A quote of the client's, on its real date (YYYY-MM-DD: approved, else sent, else started). */
export interface ClientQuote {
  clientId: string;
  on: string;
  status: string;
}

export interface PastClient {
  clientId: string;
  client: string;
  /** The day their last finished job was done, and how many days ago that was. */
  lastOn: string;
  days: number;
  last: { jobId: string; title: string; total: number; services: readonly string[] };
  /** The calendar years they've had work done in, oldest first. */
  years: number[];
  jobs: number;
}

/** A quote still waiting on someone: being priced, sent, or signed and not yet a job. */
const OPEN_QUOTE = ["draft", "sent", "changes_requested", "approved"];
export const REBOOK_FROM_DAYS = 365;
export const REBOOK_TO_DAYS = 1095;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** A finished job's brand: lights when a line (or its title) is a lighting job, else washing. */
export const jobBrand = (job: Pick<DoneJob, "title" | "services">): ProposalBrand => proposalBrand([{ name: job.title }, ...job.services.map((name) => ({ name }))]);

/**
 * Past clients worth a look, for the sales board's two history columns (for one brand, or both):
 *   * Rebook: their latest finished job was 1 to 3 years ago (365 to 1,095 days, both included),
 *     and nothing's been booked or quoted since (a quote of any kind dated after that job, an open
 *     request, a job in progress).
 *   * Repeat clients: work done in 2 or more different calendar years, and nothing open now (no
 *     quote waiting dated after their last job, no open request, no job in progress).
 * A client due to be booked again is in Rebook even when they're also a repeat client (the board
 * says so on the card), so nobody shows twice. Anyone whose last job is over 3 years ago isn't
 * shown. `busy` is the clients with an open request or a job in progress; `today` the company's date.
 * Each list is newest last job first.
 */
export function pastClients(input: { jobs: readonly DoneJob[]; quotes: readonly ClientQuote[]; busy: ReadonlySet<string>; today: string; brand: ProposalBrand | "all" }): { repeat: PastClient[]; rebook: PastClient[] } {
  const byClient = new Map<string, DoneJob[]>();
  for (const job of input.jobs) {
    if (input.brand !== "all" && jobBrand(job) !== input.brand) continue;
    const list = byClient.get(job.clientId);
    if (list) list.push(job);
    else byClient.set(job.clientId, [job]);
  }
  const quotes = new Map<string, ClientQuote[]>();
  for (const q of input.quotes) {
    const list = quotes.get(q.clientId);
    if (list) list.push(q);
    else quotes.set(q.clientId, [q]);
  }
  const repeat: PastClient[] = [];
  const rebook: PastClient[] = [];
  for (const [clientId, jobs] of byClient) {
    const last = jobs.reduce((a, b) => (b.doneOn > a.doneOn || (b.doneOn === a.doneOn && b.total > a.total) ? b : a));
    const days = daysBetween(last.doneOn, input.today);
    if (days > REBOOK_TO_DAYS || input.busy.has(clientId)) continue;
    const since = (quotes.get(clientId) ?? []).filter((q) => q.on > last.doneOn && q.status !== "archived");
    if (since.some((q) => OPEN_QUOTE.includes(q.status))) continue;
    const years = [...new Set(jobs.map((j) => Number(j.doneOn.slice(0, 4))))].sort((a, b) => a - b);
    const row: PastClient = { clientId, client: last.client, lastOn: last.doneOn, days, last: { jobId: last.jobId, title: last.title, total: last.total, services: last.services }, years, jobs: jobs.length };
    if (days >= REBOOK_FROM_DAYS && since.length === 0) rebook.push(row);
    else if (years.length >= 2) repeat.push(row);
  }
  const newestFirst = (a: PastClient, b: PastClient) => b.lastOn.localeCompare(a.lastOn) || a.client.localeCompare(b.client);
  return { repeat: repeat.sort(newestFirst), rebook: rebook.sort(newestFirst) };
}

/** The company's date (YYYY-MM-DD) a job was done on: its last finished visit's, else the job's own date. */
export function doneOn(job: { created_at: string; visits: ReadonlyArray<{ completed_at: string | null }> }, tz: string): string {
  const latest = job.visits.reduce<string | null>((a, v) => (v.completed_at && (!a || v.completed_at > a) ? v.completed_at : a), null);
  return localDate(new Date(latest ?? job.created_at), tz);
}

/* ------------------------------------------------------------ Lead sources */

/**
 * A lead source as the business can trust it: someone who came in before GoHighLevel tracked
 * sources (`since`, their first date: an instant or YYYY-MM-DD) shows "Before tracking" whatever
 * was stored for them.
 */
export function trackedSource(source: string, since: string | null | undefined, tz: string): string {
  if (!since) return source;
  const day = since.length > 10 ? localDate(new Date(since), tz) : since;
  return day < TRACKING_STARTED ? BEFORE_TRACKING : source;
}

/**
 * The date of the lead a source belongs to, for trackedSource. A client Customer Factor had before
 * June 1 can come back through a GoHighLevel lead after it: the import keeps CF's day as the
 * client's created_at, but their requests keep the lead's own GoHighLevel day. So it's the latest
 * request on or before `by` (a quote's sent date: the lead that quote answered), or with no `by`
 * their first request; with no request at all, when the client came in (`clientSince`).
 */
export function leadDate(
  requests: ReadonlyArray<{ created_at: string | null }> | null | undefined,
  clientSince: string | null | undefined,
  by?: string | null,
): string | null {
  const days = (requests ?? []).map((r) => r.created_at).filter((d): d is string => Boolean(d)).sort();
  if (by) {
    const before = days.filter((d) => d <= by);
    if (before.length) return before[before.length - 1];
  } else if (days.length) return days[0];
  return clientSince ?? null;
}

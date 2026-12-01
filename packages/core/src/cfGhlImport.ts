/**
 * Customer Factor (CF) and GoHighLevel (GHL), mirrored here every night as history to look at:
 * the files the business's own backup saves each night (~/Business Backups/<date>/ on the office
 * Mac) read into one plan, which the server applies quietly (import_cf_ghl,
 * 202612010001001_cf_ghl_import.sql). Nothing in it is ever sent to anyone.
 *
 * The files, as CF's Import/Export screens and GHL's API v2 give them (November 2026):
 *   cf-customers.csv                  every customer, one row each: "Id", "Customer Name", "Company
 *                                     Name", "First Name", "Last Name", "Street Address", "City",
 *                                     "State", "Zip Code", "Home Phone", "Work Phone", "Cell Phone",
 *                                     "Alt. Phone", "Alt. Contact", "Email", "Notes", "Marketing
 *                                     Method", "Date Added" (mm/dd/yy), "Referral"…
 *   cf-customers-jobs-estimates.csv   the same people again ("Address" for the street), a row per job
 *                                     service or estimate line. A job row has "Job Date" (mm/dd/yy;
 *                                     12/31/69 for an on-hold job with no date), "Job Type", "Job
 *                                     Details", "Price" and "Invoice Number" (an upcoming job has no
 *                                     invoice cell at all). An estimate row has one cell more than the
 *                                     header: the estimate, "MM/DD/YY <Job Type> <price>", sits under
 *                                     "Status", and its real status is the extra cell after it.
 *   cf-prospects.csv                  prospects, a row per estimate line: "Estimate Information" is
 *                                     the estimate and "Status" its status (Pending Sent Only,
 *                                     Pending Sent & Viewed, Open, Accepted & Schedulded [sic],
 *                                     Accepted, Declined, Closed, or nothing). One with no estimate
 *                                     stops two cells short.
 *   cf-customers-archived.csv,        archived customers (as the jobs-and-estimates file) and
 *   cf-prospects-archived.csv         prospects (as cf-prospects.csv).
 *   ghl-contacts.json                 GHL's contacts: id, firstName, lastName, phone (E.164), email,
 *                                     tags, dnd, dndSettings, source, customFields [{id, value}] (the
 *                                     business's "Customer Factor ID" field holds C123 or P45).
 *   ghl-opportunities.json            deals: id, contactId, pipelineId (one pipeline per brand),
 *                                     pipelineStageId, status (open, won, lost, abandoned),
 *                                     monetaryValue, source, createdAt.
 *   ghl-opportunities.csv (optional)  the same deals with each stage's name, which says what the
 *                                     stage ids are; without it the business's known stage ids are used.
 *
 * What comes of them:
 *   - A client for each CF customer (active), prospect (lead) and archived one (archived), and for
 *     each GHL contact that isn't in CF (a lead). CF's customer and prospect numbers are separate
 *     series (customer 424 and prospect 424 are different people), so a CF ID is always "C424" or
 *     "P424", as GHL's own Customer Factor ID field has it. Records are never merged by email alone:
 *     many customers share one.
 *   - CF's job rows for a customer on one past day are one completed job, a line for each service,
 *     with one completed visit that day. On-hold rows (no date) are counted, not made into visits.
 *   - CF's job rows for a customer on one day after today are one upcoming job ("cf:upjob:<CF ID>:<day>"),
 *     a line for each service, with one visit on the schedule that day at no set time (CF's export has
 *     no times). Nothing is sent about them (import_cf_ghl's upcoming_jobs). When a later night's
 *     files move a customer's upcoming job to another day, the job here moves with it (paired by
 *     `moved_from`); when CF no longer has it, it's called off here (close_upcoming); and once its
 *     day has passed and CF has it as done, it becomes that day's completed job ("cf:job:…").
 *   - CF's estimate lines for one person on one day are one quote: Pending → sent, Accepted → approved,
 *     Declined or Closed → lost, Open or nothing → draft. Its brand follows its lines (lights when one
 *     is a lighting job).
 *   - GoHighLevel's deals are the sales record (the business's own words: "The data is clean in
 *     GoHighLevel. I really just wanted to match it."). Each deal of a known pipeline whose person
 *     came in is a "deal quote" (source ID "ghl:deal:<deal id>"): the deal's name as its title, its
 *     pipeline's brand, and one line worth the deal's value ($0 when it has none). Won → approved;
 *     lost or abandoned → lost; open in Quote Sent → sent. Its started, sent and approved days are
 *     all the day GHL made the deal (createdAt, in the business's time zone), as GHL's own date filter
 *     goes by that day, so the sales board's won column adds up to GHL's won deals. A deal open in a
 *     lead stage is a request in that stage instead (source ID "ghl:opp:<deal id>"), whatever quotes
 *     the person has; one open in a stage past Quote Sent (Closed-Won, say, but not marked won) is
 *     left out and counted. A deal's quote whose deal isn't in tonight's plan any more (deleted in
 *     GHL, its contact now a test, or open again at a lead stage) is archived by the import, so the
 *     numbers keep following GHL (import_cf_ghl's close_deals). CF's estimates still come in as quotes too, but from June 1, 2026 they're
 *     the same sales again, so the sales numbers leave those out (salesDates.ts countsAsSale).
 *   - GHL contacts tagged delete-me or test contact are left out; one that texted STOP or is on Do
 *     Not Disturb comes in opted out of texts, and one unsubscribed from email (Do Not Disturb for
 *     everything or for email, or an unsubscribe tag) opted out of marketing email.
 *
 * Matching a client already in the app: by its source ID (what an earlier import made it from),
 * then its CF ID, then its GHL contact ID, then its phone (last 10 digits, when only one client
 * has it), then its email only when the incoming one has no phone and the email is only on one
 * client. A client the app made itself is only linked (its CF and GHL IDs noted), never rewritten.
 */
import { PIPELINE_STAGES, isLeadStage, type Brand, type LeadStage, type PipelineStage } from "./pipeline";
import { phoneE164 } from "./phone";
import { proposalBrand } from "./proposal";
import { phoneMatchKey } from "./recipients";
import { BUSINESS_TIME_ZONE, DEAL_QUOTE_PREFIX, TRACKING_STARTED } from "./salesDates";
import { localDate } from "./time";

// ---------------------------------------------------------------------------------------------
// The business's GHL setup
// ---------------------------------------------------------------------------------------------

/** GHL's pipelines, one per brand. */
export const GHL_PIPELINES: Readonly<Record<string, Brand>> = {
  Z0btjmoPFIpKK50u0LdK: "washing",
  "76ekPkjF8XzWkXiaWRZQ": "lights",
};

/** The stage ids the business's two pipelines had (November 2026), for when the deals' CSV isn't there to name them. */
export const GHL_KNOWN_STAGES: Readonly<Record<string, string>> = {
  "83ffaae9-d5c3-4177-8e14-ea6d68530610": "Inbound Lead",
  "7d96d794-d78d-4c40-83f7-2482ed2d3442": "Quote Sent-Pending Approval",
  "745d18cb-c24f-4241-9b4d-f2acb570e6b7": "Closed-Won",
  "72affd88-104a-4253-9353-ef7a6a05d4bd": "Closed-Lost",
  "b6006a48-026b-40f1-8e26-da1cf453c958": "Inbound Lead",
  "ff5d58e9-9d39-45e3-8153-46219b76fcc2": "Hot Inbound Lead",
  "04459de4-308a-4662-b017-760832bd0536": "In Person Estimate Booked",
  "7059f9ea-fa93-422b-8677-1020b8f197e3": "Quote Sent-Pending Approval",
  "553c8943-ac9d-4e21-a70b-28a1879d1a3d": "Closed-Won",
  "6f5025cd-1ac7-41e9-bc46-b55e6e36b3a1": "Closed-Lost",
  "5397a4f7-1e15-4586-bc3b-bfb2a96357a4": "Job Completed",
};

/** GHL's "Customer Factor ID" contact field. */
export const GHL_CF_ID_FIELD = "6pTaFTjVk9q8oj8FJi9v";

/** The one line a GHL deal's quote has, worth the deal's value. */
export const DEAL_LINE = "GoHighLevel deal";

/** Contacts tagged these are tests or on their way out of GHL: they don't come in. */
const SKIP_TAGS = ["delete-me", "test contact"];
/** GHL's own workflow tags (estimate follow-up on/off): they say nothing about the person. */
const WORKFLOW_TAG = /^efu-|^in quote followup$/i;
/** A tag saying the person texted STOP. */
const UNSUBSCRIBED_TAG = /unsubscribe/i;
/** An unsubscribe tag that says it was from texts ('unsubscribed on sms - replied "stop"'): email stays on. */
const TEXTS_ONLY_TAG = /\bsms\b|\btexts?\b/i;

// ---------------------------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------------------------

/** A CSV file as rows: quoted cells may hold commas, quotes ("") and new lines; \r\n or \n ends a row. */
export function parseCfCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") row.push(field), (field = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      row.push(field), (field = "");
      rows.push(row), (row = []);
    } else field += ch;
  }
  if (field !== "" || row.length) row.push(field), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** "11/25/25" (or 11/25/2025) as 2025-11-25; null for CF's empty date (12/31/69) or anything else. */
export function cfDate(value: string | null | undefined): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec((value ?? "").trim());
  if (!m) return null;
  const year = m[3]!.length === 4 ? Number(m[3]) : 2000 + Number(m[3]);
  if (year === 2069 || year === 1969 || year < 2000) return null;
  const iso = `${year}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
}

/** "1,250.00" or "-45" as a number of dollars; null when it isn't one. */
export function cfMoney(value: string | null | undefined): number | null {
  const text = (value ?? "").replace(/[$,\s]/g, "");
  if (!/^-?\d*\.?\d+$/.test(text)) return null;
  return Math.round(Number(text) * 100) / 100;
}

/** A phone number CF or GHL wrote, as E.164 (the first whole US number in it); null when there's none. */
export function cfPhone(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  const whole = phoneE164(text);
  if (whole) return whole;
  const m = /(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/.exec(text);
  return m ? phoneE164(`${m[1]}${m[2]}${m[3]}`) : null;
}

const tidy = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const lower = (value: string | null | undefined) => tidy(value).toLowerCase();
const emailOf = (value: string | null | undefined) => {
  const e = lower(value);
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null;
};

/** A header as a key: lowercase letters and digits ("Marketing method" and "Marketing Method" read alike). */
const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, "");

function columns(headers: readonly string[]) {
  const keys = headers.map(headerKey);
  const index = (...names: string[]) => {
    for (const name of names) {
      const i = keys.indexOf(headerKey(name));
      if (i >= 0) return i;
    }
    return -1;
  };
  return { index, cell: (row: readonly string[], i: number) => (i >= 0 ? (row[i] ?? "").trim() : "") };
}

// ---------------------------------------------------------------------------------------------
// CF estimates' and jobs' wording
// ---------------------------------------------------------------------------------------------

export type CfQuoteStatus = "draft" | "sent" | "approved" | "lost";

/** CF's estimate status in the app's words: Pending → sent, Accepted → approved, Declined or Closed → lost, Open or nothing → draft. Null for one it doesn't know. */
export function cfEstimateStatus(value: string | null | undefined): CfQuoteStatus | null {
  const v = lower(value);
  if (!v || v === "open") return "draft";
  if (v.startsWith("pending")) return "sent";
  if (v.startsWith("accepted")) return "approved";
  if (v.startsWith("declined") || v.startsWith("closed")) return "lost";
  return null;
}

/** "11/25/25 Driveway Cleaning 325.00": the day, the job type and the price (null when the end isn't one). */
export function cfEstimateLine(value: string): { date: string | null; jobType: string; price: number | null } | null {
  const m = /^(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.*)$/.exec(tidy(value));
  if (!m) return null;
  const rest = m[2]!;
  const last = /^(.*?)\s+(-?[\d,]*\.?\d+)$/.exec(rest);
  return last && cfMoney(last[2]) !== null
    ? { date: cfDate(m[1]), jobType: tidy(last[1]), price: cfMoney(last[2]) }
    : { date: cfDate(m[1]), jobType: tidy(rest), price: null };
}

/** A job type as the price list spells it when it's the same words in another case; else as CF has it, spaces tidied. */
export function priceListName(jobType: string, priceList: ReadonlyMap<string, string>): string {
  const name = tidy(jobType);
  return priceList.get(name.toLowerCase()) ?? name;
}

const ORDER: Record<CfQuoteStatus, number> = { approved: 4, sent: 3, draft: 2, lost: 1 };

// ---------------------------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------------------------

export interface CfGhlFiles {
  "cf-customers.csv"?: string;
  "cf-customers-jobs-estimates.csv"?: string;
  "cf-prospects.csv"?: string;
  "cf-customers-archived.csv"?: string;
  "cf-prospects-archived.csv"?: string;
  "ghl-contacts.json"?: string;
  "ghl-opportunities.json"?: string;
  "ghl-opportunities.csv"?: string;
}
export const CF_GHL_FILES = [
  "cf-customers.csv", "cf-customers-jobs-estimates.csv", "cf-prospects.csv", "cf-customers-archived.csv", "cf-prospects-archived.csv",
  "ghl-contacts.json", "ghl-opportunities.json", "ghl-opportunities.csv",
] as const satisfies ReadonlyArray<keyof CfGhlFiles>;
export type CfGhlFileName = (typeof CF_GHL_FILES)[number];

/**
 * The files a real import needs, every night: with one of them missing (CF signed out, GHL down)
 * people would look gone or come in from the wrong side (a GHL contact in place of its CF record), so
 * the import waits for a night they all come. A dry run looks at whatever is there.
 */
export const CF_GHL_REQUIRED_FILES = ["cf-customers.csv", "cf-customers-jobs-estimates.csv", "cf-prospects.csv", "ghl-contacts.json"] as const satisfies readonly CfGhlFileName[];

/** Which of the needed files didn't come, or came empty. */
export function missingCfGhlFiles(files: CfGhlFiles): CfGhlFileName[] {
  return CF_GHL_REQUIRED_FILES.filter((name) => !files[name]?.trim());
}

/** A client already in the app, as much as matching needs. */
export interface CfGhlExistingClient {
  id: string;
  phone: string | null;
  email: string | null;
  custom_fields: Record<string, unknown> | null;
}

export interface PlanLine { name: string; description: string | null; quantity: number; unit_price: number }
export interface PlanAddress { line1: string; line2: string | null; city: string | null; region: string | null; postal_code: string | null }

export interface PlanClient {
  /** What it's made from: "cf:C123", "cf:P45" or "ghl:<contact id>". */
  source_id: string;
  /** The client already in the app it is, and how that was told. */
  id: string | null;
  matched_by: "source" | "cf_id" | "ghl_id" | "phone" | "email" | null;
  /** Made by an earlier import (so this one keeps it up to date), rather than by the app. */
  owned: boolean;
  display_name: string;
  company_name: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  lead_source: string | null;
  status: "active" | "lead" | "archived";
  tags: string[];
  sms_opt_out: boolean;
  /** Unsubscribed from email in GHL: no marketing email here (never turned back on). */
  email_opt_out: boolean;
  created_on: string | null;
  custom: { cf_id: string | null; ghl_contact_id: string | null; cf_date_added: string | null };
  property: PlanAddress | null;
}

export interface PlanQuote {
  /** "cf:est:<CF ID>:<day>" for a CF estimate, "ghl:deal:<deal id>" for a GHL deal. */
  source_id: string;
  client_source_id: string;
  title: string;
  status: CfQuoteStatus;
  /** CF's own word for the estimate's status; null for a GHL deal. */
  cf_status: string | null;
  brand: Brand;
  created_on: string;
  pipeline_stage: PipelineStage | null;
  lines: PlanLine[];
}

export interface PlanJob {
  source_id: string;
  client_source_id: string;
  title: string;
  brand: Brand;
  done_on: string;
  invoice_numbers: string[];
  lines: PlanLine[];
}

/** A job CF has booked after today: one visit that day, at no set time. */
export interface PlanUpcomingJob {
  /** "cf:upjob:<CF ID>:<day>". */
  source_id: string;
  client_source_id: string;
  title: string;
  brand: Brand;
  scheduled_on: string;
  /** The upcoming job here it was before CF moved it to this day ("cf:upjob:<CF ID>:<old day>"). */
  moved_from?: string;
  lines: PlanLine[];
}

/** What an upcoming CF job's source ID starts with. Once its day passes and CF has it done, it's "cf:job:…". */
export const CF_UPCOMING_JOB_PREFIX = "cf:upjob:";

export interface PlanRequest {
  source_id: string;
  client_source_id: string;
  title: string;
  details: string;
  brand: Brand;
  stage: LeadStage;
  created_on: string | null;
}

export interface CfGhlPlan {
  clients: PlanClient[];
  quotes: PlanQuote[];
  jobs: PlanJob[];
  /** CF's jobs booked after today. */
  upcoming_jobs: PlanUpcomingJob[];
  /**
   * Whether CF's jobs file came and reads as one (its job columns, and at least one dated job), so an
   * upcoming job CF no longer has can be called off. A file that's empty, has other columns, or is
   * something else saved under its name doesn't count: nothing is called off that night.
   */
  has_cf_jobs: boolean;
  requests: PlanRequest[];
  /** Whether GHL's deals came, so a request whose deal is no longer open, or a deal's quote GHL no longer has, can be closed. */
  has_deals: boolean;
  /** What isn't brought in, counted. */
  left_out: {
    /** CF's on-hold job rows (12/31/69, no day): the owner decides about these at the switch-over. */
    on_hold_job_rows: number;
    skipped_contacts: number;
    /** GHL deals whose person isn't brought in (a test or delete-me contact, or none at all). */
    deals_without_a_client: number;
    /** GHL deals still open in a stage past Quote Sent (Closed-Won, Closed-Lost, Job Completed) but not marked won or lost there. */
    open_deals_past_quote_sent: number;
    rows_without_an_id: number;
  };
  /** Quotes made from estimate lines of one day whose CF statuses differ: each is as the furthest along of them. */
  mixed_status_quotes: number;
  /** Things worth a look, by CF ID or GHL id (never a name). */
  problems: string[];
}

export interface CfGhlOptions {
  existing?: readonly CfGhlExistingClient[];
  /** The price list's names, to spell CF's job types the same. */
  priceList?: readonly string[];
  /** Today where the business is (YYYY-MM-DD): jobs after it are upcoming. */
  today: string;
  /** The source IDs of the upcoming CF jobs already here and still on (status active), to follow one CF moved. */
  upcoming?: readonly string[];
  /** The business's time zone, for the day a GHL deal or lead was made (America/New_York when not given). */
  timeZone?: string;
}

interface CfPerson {
  cfId: string;
  kind: "C" | "P";
  archived: boolean;
  row: Record<string, string>;
}

/** The cells a person's row has, by the names both CF files use. */
function personCells(headers: readonly string[], row: readonly string[]): Record<string, string> {
  const c = columns(headers);
  const get = (...names: string[]) => c.cell(row, c.index(...names));
  return {
    id: get("Id"),
    name: get("Customer Name", "Prospect Name"),
    company: get("Company Name"),
    first: get("First Name"),
    last: get("Last Name"),
    street: get("Street Address", "Address"),
    street2: get("Address 2"),
    city: get("City"),
    state: get("State"),
    zip: get("Zip Code"),
    home: get("Home Phone"),
    work: get("Work Phone"),
    cell: get("Cell Phone"),
    alt: get("Alt. Phone"),
    altContact: get("Alt. Contact"),
    email: get("Email"),
    notes: get("Notes"),
    marketing: get("Marketing Method"),
    added: get("Date Added", "Date Prospect Added"),
    referral: get("Referral"),
  };
}

/** Builds the plan from the night's files. Pure: the same files and clients give the same plan. */
export function planCfGhlImport(files: CfGhlFiles, options: CfGhlOptions): CfGhlPlan {
  const problems: string[] = [];
  const leftOut = { on_hold_job_rows: 0, skipped_contacts: 0, deals_without_a_client: 0, open_deals_past_quote_sent: 0, rows_without_an_id: 0 };
  const tz = options.timeZone || BUSINESS_TIME_ZONE;
  const priceList = new Map((options.priceList ?? []).map((n) => [tidy(n).toLowerCase(), tidy(n)]));

  // ---- CF people -----------------------------------------------------------------------------
  const people = new Map<string, CfPerson>();
  const estimateLines: Array<{ cfId: string; date: string; jobType: string; price: number; status: CfQuoteStatus; cfStatus: string }> = [];
  const jobRows: Array<{ cfId: string; date: string; jobType: string; details: string; price: number; invoice: string }> = [];
  const upcomingRows: Array<{ cfId: string; date: string; jobType: string; details: string; price: number }> = [];

  const addPerson = (kind: "C" | "P", archived: boolean, cells: Record<string, string>, replace: boolean) => {
    const cfId = `${kind}${cells.id}`;
    const had = people.get(cfId);
    // A live record wins over its archived copy; the plain customers file wins over its jobs file.
    if (!had || (replace && !(had.archived === false && archived))) people.set(cfId, { cfId, kind, archived, row: cells });
    return cfId;
  };

  // CF's jobs file read as one: it has the job columns and at least one dated job row. Only then can
  // an upcoming job missing from it be taken as gone from CF (an empty export, renamed columns or a
  // login page saved in its place must not call off every booked job).
  let jobsFileDatedRows = 0;
  let jobsFileHasColumns = false;

  // Whose jobs and estimates came from which file: a person in two files (live and archived) has them once.
  const historyFrom = new Map<string, CfGhlFileName>();
  const readPeople = (name: CfGhlFileName, kind: "C" | "P", archived: boolean, withHistory: boolean, isMaster: boolean) => {
    const text = files[name as keyof CfGhlFiles];
    if (!text) return;
    const [headers, ...rows] = parseCfCsv(text);
    if (!headers) return;
    const c = columns(headers);
    const statusAt = c.index("Status");
    const infoAt = c.index("Estimate Information");
    const jobDate = c.index("Job Date");
    const jobType = c.index("Job Type");
    const jobDetails = c.index("Job Details");
    const price = c.index("Price");
    const invoice = c.index("Invoice Number");
    const isJobsFile = name === "cf-customers-jobs-estimates.csv";
    if (isJobsFile) jobsFileHasColumns = jobDate >= 0 && jobType >= 0;
    for (const row of rows) {
      const cells = personCells(headers, row);
      if (!/^\d+$/.test(cells.id ?? "")) {
        leftOut.rows_without_an_id++;
        continue;
      }
      const cfId = addPerson(kind, archived, cells, isMaster);
      if (!withHistory) continue;
      if ((historyFrom.get(cfId) ?? name) !== name) continue;
      historyFrom.set(cfId, name);
      // An estimate: the prospects files say it under "Estimate Information" with its status after;
      // the customers' files have one cell more than the header, the estimate under "Status" and its
      // status in that extra cell.
      let estimate = "";
      let status = "";
      if (row.length > headers.length && statusAt >= 0) {
        estimate = (row[statusAt] ?? "").trim();
        status = (row[row.length - 1] ?? "").trim();
      } else if (infoAt >= 0 && /^\d{1,2}\/\d{1,2}\/\d{2}/.test((row[infoAt] ?? "").trim())) {
        estimate = (row[infoAt] ?? "").trim();
        status = c.cell(row, statusAt);
      }
      if (estimate) {
        const line = cfEstimateLine(estimate);
        const mapped = cfEstimateStatus(status);
        if (!line || !line.date) {
          problems.push(`${cfId}: an estimate line CF wrote as "${estimate.replace(/\d{3,}/g, "…").slice(0, 60)}" isn't one this can read`);
          continue;
        }
        if (!mapped) problems.push(`${cfId}: estimate status "${status}" isn't one CF had before, so it came in as a draft`);
        if (line.price === null) problems.push(`${cfId}: an estimate line on ${line.date} has no price, so it came in at $0`);
        estimateLines.push({ cfId, date: line.date, jobType: priceListName(line.jobType, priceList), price: line.price ?? 0, status: mapped ?? "draft", cfStatus: status });
        continue;
      }
      // A job service.
      const type = c.cell(row, jobType);
      const day = c.cell(row, jobDate);
      if (jobDate < 0 || (!type && !day)) continue;
      const date = cfDate(day);
      if (!date) {
        leftOut.on_hold_job_rows++;
        continue;
      }
      if (isJobsFile) jobsFileDatedRows++;
      const amount = cfMoney(c.cell(row, price));
      if (date > options.today) {
        if (amount === null) problems.push(`${cfId}: an upcoming job on ${date} has no price, so it came in at $0`);
        upcomingRows.push({ cfId, date, jobType: priceListName(type || "Job", priceList), details: (row[jobDetails] ?? "").trim(), price: amount ?? 0 });
        continue;
      }
      if (amount === null) problems.push(`${cfId}: a job on ${date} has no price, so it came in at $0`);
      jobRows.push({
        cfId, date, jobType: priceListName(type || "Job", priceList), details: (row[jobDetails] ?? "").trim(), price: amount ?? 0, invoice: c.cell(row, invoice),
      });
    }
  };
  readPeople("cf-customers.csv", "C", false, false, true);
  readPeople("cf-customers-jobs-estimates.csv", "C", false, true, false);
  readPeople("cf-customers-archived.csv", "C", true, true, true);
  readPeople("cf-prospects.csv", "P", false, true, true);
  readPeople("cf-prospects-archived.csv", "P", true, true, true);

  // ---- GHL -----------------------------------------------------------------------------------
  type GhlContact = {
    id: string; firstName?: string | null; lastName?: string | null; contactName?: string | null; companyName?: string | null;
    phone?: string | null; email?: string | null; tags?: string[] | null; dnd?: boolean | null;
    dndSettings?: Record<string, { status?: string } | null> | null; source?: string | null; dateAdded?: string | null;
    address?: string | null; city?: string | null; state?: string | null; postalCode?: string | null;
    customFields?: Array<{ id?: string; value?: unknown }> | null;
  };
  type GhlDeal = {
    id: string; contactId?: string | null; pipelineId?: string | null; pipelineStageId?: string | null; status?: string | null;
    monetaryValue?: number | null; source?: string | null; createdAt?: string | null; name?: string | null;
  };
  const readJson = <T>(name: CfGhlFileName): T[] => {
    const text = files[name as keyof CfGhlFiles];
    if (!text) return [];
    try {
      const data = JSON.parse(text) as unknown;
      const list = Array.isArray(data) ? data : data && typeof data === "object" ? Object.values(data as Record<string, unknown>).find(Array.isArray) : null;
      return Array.isArray(list) ? (list.filter((x) => x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string") as T[]) : [];
    } catch {
      problems.push(`${name} isn't JSON this can read, so it was left out`);
      return [];
    }
  };
  const contacts = readJson<GhlContact>("ghl-contacts.json");
  const deals = readJson<GhlDeal>("ghl-opportunities.json");
  const stageNames = new Map(Object.entries(GHL_KNOWN_STAGES));
  if (files["ghl-opportunities.csv"]) {
    // The deals' CSV names each deal's stage: with the JSON's stage ids, that names every stage used.
    const [headers, ...rows] = parseCfCsv(files["ghl-opportunities.csv"]);
    const c = columns(headers ?? []);
    const byDeal = new Map(rows.map((r) => [c.cell(r, c.index("id")), c.cell(r, c.index("stage"))]));
    for (const d of deals) {
      const name = byDeal.get(d.id);
      if (d.pipelineStageId && name && name !== d.pipelineStageId) stageNames.set(d.pipelineStageId, name);
    }
  }

  // ---- Clients -------------------------------------------------------------------------------
  const clients = new Map<string, PlanClient>();
  const cfPhone10 = new Map<string, string[]>();
  const cfEmails = new Map<string, string[]>();
  for (const p of people.values()) {
    const r = p.row;
    const cell = cfPhone(r.cell);
    const home = cfPhone(r.home);
    const primary = cell ?? home ?? cfPhone(r.work) ?? cfPhone(r.alt);
    const others = ([["Home", r.home], ["Work", r.work], ["Cell", r.cell], ["Alt.", r.alt]] as const)
      .filter(([, v]) => tidy(v) && cfPhone(v) !== primary)
      .map(([label, v]) => `${label} ${tidy(v)}`);
    const name = tidy(r.name) || tidy(`${r.first ?? ""} ${r.last ?? ""}`) || tidy(r.company) || `Customer Factor ${p.cfId}`;
    const notes = [
      tidy(r.notes) ? r.notes!.trim() : null,
      others.length ? `Other phones: ${others.join(", ")}` : null,
      tidy(r.altContact) ? `Other contact: ${tidy(r.altContact)}` : null,
      tidy(r.referral) ? `Referred by: ${tidy(r.referral)}` : null,
    ].filter(Boolean).join("\n");
    const added = cfDate(r.added);
    clients.set(`cf:${p.cfId}`, {
      source_id: `cf:${p.cfId}`,
      id: null, matched_by: null, owned: false,
      display_name: name.slice(0, 200),
      company_name: tidy(r.company) || null,
      phone: primary,
      email: emailOf(r.email),
      notes: notes || null,
      lead_source: tidy(r.marketing) || null,
      status: p.archived ? "archived" : p.kind === "C" ? "active" : "lead",
      tags: [],
      sms_opt_out: false,
      email_opt_out: false,
      created_on: added,
      custom: { cf_id: p.cfId, ghl_contact_id: null, cf_date_added: added },
      property: tidy(r.street) && !/^\d+$/.test(tidy(r.street))
        ? { line1: tidy(r.street).slice(0, 200), line2: tidy(r.street2) || null, city: tidy(r.city) || null, region: tidy(r.state) || null, postal_code: tidy(r.zip) || null }
        : null,
    });
    const key = phoneMatchKey(primary);
    if (key) cfPhone10.set(key, [...(cfPhone10.get(key) ?? []), `cf:${p.cfId}`]);
    const email = emailOf(r.email);
    if (email) cfEmails.set(email, [...(cfEmails.get(email) ?? []), `cf:${p.cfId}`]);
  }

  // GHL contacts: onto their CF record (by GHL's CF ID field, then phone, then a lone email), or a lead of their own.
  const contactClient = new Map<string, string>();
  for (const g of contacts) {
    const tags = (g.tags ?? []).map(tidy).filter(Boolean);
    if (tags.some((t) => SKIP_TAGS.includes(t.toLowerCase()))) {
      leftOut.skipped_contacts++;
      continue;
    }
    const optOut = Boolean(g.dnd) || Object.values(g.dndSettings ?? {}).some((s) => s?.status === "active" || s?.status === "permanent") || tags.some((t) => UNSUBSCRIBED_TAG.test(t));
    // Email: on Do Not Disturb for everything or for email, or tagged unsubscribed (not just from texts).
    const emailOptOut = Boolean(g.dnd) || tags.some((t) => UNSUBSCRIBED_TAG.test(t) && !TEXTS_ONLY_TAG.test(t)) ||
      Object.entries(g.dndSettings ?? {}).some(([channel, s]) => channel.toLowerCase() === "email" && (s?.status === "active" || s?.status === "permanent"));
    const kept = tags.filter((t) => !WORKFLOW_TAG.test(t) && !UNSUBSCRIBED_TAG.test(t));
    const phone = cfPhone(g.phone);
    const email = emailOf(g.email);
    const cfField = tidy(String((g.customFields ?? []).find((f) => f.id === GHL_CF_ID_FIELD)?.value ?? "")).toUpperCase();
    let target = /^[CP]\d+$/.test(cfField) && clients.has(`cf:${cfField}`) ? `cf:${cfField}` : null;
    if (!target && phone) {
      const same = cfPhone10.get(phoneMatchKey(phone)) ?? [];
      if (same.length === 1) target = same[0]!;
    }
    if (!target && !phone && email) {
      const same = cfEmails.get(email) ?? [];
      if (same.length === 1) target = same[0]!;
    }
    const linked = target ? clients.get(target)! : null;
    if (linked && linked.custom.ghl_contact_id) {
      problems.push(`GHL contact ${g.id} is the same person as ${linked.custom.cf_id} (GHL contact ${linked.custom.ghl_contact_id}), a duplicate in GHL; its tags were added there`);
    }
    if (linked) {
      linked.custom.ghl_contact_id ??= g.id;
      linked.tags = [...new Set([...linked.tags, ...kept])];
      linked.sms_opt_out ||= optOut;
      linked.email_opt_out ||= emailOptOut;
      // CF is the master list: its phone and email stand, GHL's aren't added to them.
      linked.lead_source ??= tidy(g.source) || null;
      contactClient.set(g.id, linked.source_id);
      continue;
    }
    if (/^[CP]\d+$/.test(cfField)) problems.push(`GHL contact ${g.id} says it's ${cfField}, which isn't in Customer Factor's files; it came in as a lead of its own`);
    const name = tidy(g.contactName) || tidy(`${g.firstName ?? ""} ${g.lastName ?? ""}`) || tidy(g.companyName) || phone || email || "Lead from GoHighLevel";
    const added = /^\d{4}-\d{2}-\d{2}/.test(g.dateAdded ?? "") ? g.dateAdded!.slice(0, 10) : null;
    clients.set(`ghl:${g.id}`, {
      source_id: `ghl:${g.id}`,
      id: null, matched_by: null, owned: false,
      display_name: name.slice(0, 200),
      company_name: tidy(g.companyName) || null,
      phone, email, notes: null,
      lead_source: tidy(g.source) || null,
      status: "lead",
      tags: [...new Set(kept)],
      sms_opt_out: optOut,
      email_opt_out: emailOptOut,
      created_on: added,
      custom: { cf_id: null, ghl_contact_id: g.id, cf_date_added: null },
      property: tidy(g.address) ? { line1: tidy(g.address).slice(0, 200), line2: null, city: tidy(g.city) || null, region: tidy(g.state) || null, postal_code: tidy(g.postalCode) || null } : null,
    });
    contactClient.set(g.id, `ghl:${g.id}`);
  }

  matchExisting([...clients.values()], options.existing ?? []);

  // A CF record brought in before that isn't in CF's files any more (merged or deleted there, or a
  // prospect who became a customer and couldn't be told by phone or GHL ID): left as it is, and said,
  // so a duplicate can be merged by hand. Only when all of CF's people came, so a missing file isn't
  // taken for missing people.
  if (files["cf-customers.csv"] && files["cf-prospects.csv"]) {
    const kept = new Set([...clients.values()].flatMap((c) => (c.id ? [c.id] : [])));
    for (const c of options.existing ?? []) {
      const source = typeof c.custom_fields?.source_id === "string" ? c.custom_fields.source_id : "";
      if (source.startsWith("cf:") && !kept.has(c.id) && !clients.has(source)) {
        problems.push(`${source.slice(3)} isn't in Customer Factor's files any more (merged, deleted, or now a customer under another ID?); it was left as it is`);
      }
    }
  }

  // ---- Quotes --------------------------------------------------------------------------------
  const quoteGroups = new Map<string, typeof estimateLines>();
  for (const l of estimateLines) {
    const key = `cf:est:${l.cfId}:${l.date}`;
    quoteGroups.set(key, [...(quoteGroups.get(key) ?? []), l]);
  }
  const quotes: PlanQuote[] = [];
  let mixedStatuses = 0;
  for (const [key, lines] of quoteGroups) {
    const first = lines[0]!;
    const status = lines.map((l) => l.status).reduce((a, b) => (ORDER[b] > ORDER[a] ? b : a));
    // Two estimates on one day (one accepted, one still pending, say) are one quote, as the furthest along.
    if (lines.some((l) => l.status !== first.status)) mixedStatuses++;
    const planLines = lines.map((l) => ({ name: l.jobType.slice(0, 200), description: null, quantity: 1, unit_price: l.price }));
    quotes.push({
      source_id: key,
      client_source_id: `cf:${first.cfId}`,
      title: titleFor(planLines),
      status,
      cf_status: lines.find((l) => l.status === status)!.cfStatus || "Open",
      brand: proposalBrand(planLines),
      created_on: first.date,
      pipeline_stage: null,
      lines: planLines,
    });
  }

  // ---- Jobs ----------------------------------------------------------------------------------
  const jobGroups = new Map<string, typeof jobRows>();
  for (const r of jobRows) {
    const key = `cf:job:${r.cfId}:${r.date}`;
    jobGroups.set(key, [...(jobGroups.get(key) ?? []), r]);
  }
  const jobs: PlanJob[] = [...jobGroups].map(([key, rows]) => {
    const lines = rows.map((r) => ({ name: r.jobType.slice(0, 200), description: r.details ? r.details.slice(0, 1000) : null, quantity: 1, unit_price: r.price }));
    return {
      source_id: key,
      client_source_id: `cf:${rows[0]!.cfId}`,
      title: titleFor(lines),
      brand: proposalBrand(lines),
      done_on: rows[0]!.date,
      invoice_numbers: [...new Set(rows.map((r) => r.invoice).filter(Boolean))],
      lines,
    };
  });

  // ---- Upcoming jobs -------------------------------------------------------------------------
  // A customer's services on one day after today are one job, as past ones are.
  const upcomingGroups = new Map<string, typeof upcomingRows>();
  for (const r of upcomingRows) {
    const key = `${CF_UPCOMING_JOB_PREFIX}${r.cfId}:${r.date}`;
    upcomingGroups.set(key, [...(upcomingGroups.get(key) ?? []), r]);
  }
  const upcomingJobs: PlanUpcomingJob[] = [...upcomingGroups].map(([key, rows]) => {
    const lines = rows.map((r) => ({ name: r.jobType.slice(0, 200), description: r.details ? r.details.slice(0, 1000) : null, quantity: 1, unit_price: r.price }));
    return { source_id: key, client_source_id: `cf:${rows[0]!.cfId}`, title: titleFor(lines), brand: proposalBrand(lines), scheduled_on: rows[0]!.date, lines };
  });
  pairMovedJobs(upcomingJobs, options.upcoming ?? [], new Set(jobs.map((j) => j.source_id)));

  // ---- GHL deals -----------------------------------------------------------------------------
  // The day GHL made a deal or lead, where the business is (createdAt is UTC: 2 am UTC is still the day before in Georgia).
  const dealDay = (at: string | null | undefined): string | null => {
    const t = Date.parse(at ?? "");
    return Number.isFinite(t) ? localDate(new Date(t), tz) : null;
  };
  const requests: PlanRequest[] = [];
  for (const d of deals) {
    const client = d.contactId ? contactClient.get(d.contactId) : undefined;
    if (!client) {
      leftOut.deals_without_a_client++;
      continue;
    }
    const brand = (d.pipelineId && GHL_PIPELINES[d.pipelineId]) || null;
    if (!brand) {
      problems.push(`GHL deal ${d.id} is in a pipeline this doesn't know, so it was left out`);
      continue;
    }
    const day = dealDay(d.createdAt);
    const value = typeof d.monetaryValue === "number" && Number.isFinite(d.monetaryValue) ? Math.round(d.monetaryValue * 100) / 100 : 0;
    const status = lower(d.status);
    let quoteStatus: CfQuoteStatus | null = null;
    let stage: PipelineStage | null = null;
    let stageName = "";
    if (status === "won") quoteStatus = "approved";
    else if (status === "lost" || status === "abandoned") quoteStatus = "lost";
    else if (status === "open") {
      stageName = (d.pipelineStageId && stageNames.get(d.pipelineStageId)) || "";
      stage = PIPELINE_STAGES.find((s) => s.label.toLowerCase() === stageName.toLowerCase())?.key ?? null;
      if (!stage) {
        problems.push(`GHL deal ${d.id} is in a stage this doesn't know (${d.pipelineStageId ?? "none"}), so it was left out`);
        continue;
      }
      if (stage === "quote_sent") quoteStatus = "sent";
      else if (!isLeadStage(stage)) {
        leftOut.open_deals_past_quote_sent++;
        continue;
      }
    } else {
      problems.push(`GHL deal ${d.id} has a status this doesn't know (${tidy(d.status) || "none"}), so it was left out`);
      continue;
    }

    if (quoteStatus) {
      if (!day) {
        problems.push(`GHL deal ${d.id} has no date it was made, so it was left out`);
        continue;
      }
      quotes.push({
        source_id: `${DEAL_QUOTE_PREFIX}${d.id}`,
        client_source_id: client,
        title: tidy(d.name).slice(0, 200) || (brand === "lights" ? "Christmas lights deal" : "Washing deal"),
        status: quoteStatus,
        cf_status: null,
        brand,
        created_on: day,
        pipeline_stage: quoteStatus === "sent" ? "quote_sent" : null,
        lines: [{ name: DEAL_LINE, description: null, quantity: 1, unit_price: value }],
      });
      continue;
    }

    // Open in a lead stage: a lead (a request) in that stage, as GHL has it.
    const worth = value > 0 ? `, worth $${value.toFixed(2)}` : "";
    requests.push({
      source_id: `ghl:opp:${d.id}`,
      client_source_id: client,
      title: brand === "lights" ? "Christmas lights lead" : "Washing lead",
      details: `From GoHighLevel: ${stageName}${tidy(d.source) ? `, from ${tidy(d.source)}` : ""}${worth}.`,
      brand,
      stage: stage as LeadStage,
      created_on: day,
    });
  }

  return {
    clients: [...clients.values()],
    quotes,
    jobs,
    upcoming_jobs: upcomingJobs,
    has_cf_jobs: jobsFileHasColumns && jobsFileDatedRows > 0,
    requests,
    // Without the contacts no deal has a person, so none would be "still open": closing leads then would close them all.
    has_deals: Boolean(files["ghl-opportunities.json"]) && deals.length > 0 && contacts.length > 0,
    left_out: leftOut,
    mixed_status_quotes: mixedStatuses,
    problems,
  };
}

/**
 * A customer's upcoming job that CF moved to another day: tonight it has a day it didn't have, and
 * a day the app has is gone (and isn't tonight's finished job either, which takes that one over).
 * For each customer, the days that went and the days that came are paired in date order, and each
 * new one is marked `moved_from` the old, so the job here moves rather than being called off and
 * made again. Any left over are new, or called off.
 */
function pairMovedJobs(upcoming: PlanUpcomingJob[], existing: readonly string[], doneTonight: ReadonlySet<string>) {
  const tonight = new Set(upcoming.map((j) => j.source_id));
  const cfIdOf = (sourceId: string) => sourceId.slice(CF_UPCOMING_JOB_PREFIX.length).split(":")[0] ?? "";
  const gone = new Map<string, string[]>();
  for (const id of existing) {
    if (!id.startsWith(CF_UPCOMING_JOB_PREFIX) || tonight.has(id)) continue;
    // Its day passed and CF has it done: tonight's completed job takes it over.
    if (doneTonight.has(`cf:job:${id.slice(CF_UPCOMING_JOB_PREFIX.length)}`)) continue;
    const cfId = cfIdOf(id);
    gone.set(cfId, [...(gone.get(cfId) ?? []), id]);
  }
  const known = new Set(existing);
  const fresh = upcoming.filter((j) => !known.has(j.source_id)).sort((a, b) => (a.scheduled_on < b.scheduled_on ? -1 : a.scheduled_on > b.scheduled_on ? 1 : 0));
  for (const job of fresh) {
    const old = gone.get(cfIdOf(job.source_id));
    if (!old?.length) continue;
    old.sort();
    job.moved_from = old.shift()!;
  }
}

/** A quote's or job's title from its lines: "House Washing, Driveway Cleaning". */
function titleFor(lines: readonly PlanLine[]): string {
  const names = [...new Set(lines.map((l) => l.name))];
  const title = names.join(", ");
  return (title.length > 200 ? `${title.slice(0, 197)}...` : title) || "Customer Factor work";
}

/**
 * Finds each incoming client among those already in the app: by source ID, CF ID, GHL contact ID,
 * then a phone only one client has (here and in the files), then an email only one has, for one
 * with no phone. Each client here is matched at most once.
 */
function matchExisting(plan: PlanClient[], existing: readonly CfGhlExistingClient[]) {
  const field = (c: CfGhlExistingClient, key: string) => {
    const v = c.custom_fields?.[key];
    return typeof v === "string" && v ? v : null;
  };
  const claimed = new Set<string>();
  const take = (p: PlanClient, c: CfGhlExistingClient | undefined, by: NonNullable<PlanClient["matched_by"]>) => {
    if (!c || claimed.has(c.id) || p.id) return;
    claimed.add(c.id);
    p.id = c.id;
    p.matched_by = by;
    const source = field(c, "source_id") ?? "";
    p.owned = source.startsWith("cf:") || source.startsWith("ghl:");
  };
  const index = (key: (c: CfGhlExistingClient) => string | null) => {
    const map = new Map<string, CfGhlExistingClient[]>();
    for (const c of existing) {
      const k = key(c);
      if (k) map.set(k, [...(map.get(k) ?? []), c]);
    }
    return map;
  };
  const one = (list: CfGhlExistingClient[] | undefined) => (list && list.length === 1 ? list[0] : undefined);
  const bySource = index((c) => field(c, "source_id"));
  const byCf = index((c) => field(c, "cf_id")?.toUpperCase() ?? null);
  const byGhl = index((c) => field(c, "ghl_contact_id"));
  const byPhone = index((c) => phoneMatchKey(c.phone) || null);
  const byEmail = index((c) => emailOf(c.email));
  // The strong matches first, for everyone, so a phone match can't take a client someone else is by ID.
  for (const p of plan) take(p, one(bySource.get(p.source_id)), "source");
  for (const p of plan) if (p.custom.cf_id) take(p, one(byCf.get(p.custom.cf_id)), "cf_id");
  for (const p of plan) if (p.custom.ghl_contact_id) take(p, one(byGhl.get(p.custom.ghl_contact_id)) ?? one(bySource.get(`ghl:${p.custom.ghl_contact_id}`)), "ghl_id");
  const planPhones = new Map<string, number>();
  const planEmails = new Map<string, number>();
  for (const p of plan) {
    const k = phoneMatchKey(p.phone);
    if (k) planPhones.set(k, (planPhones.get(k) ?? 0) + 1);
    if (p.email) planEmails.set(p.email, (planEmails.get(p.email) ?? 0) + 1);
  }
  for (const p of plan) {
    const k = phoneMatchKey(p.phone);
    if (k && planPhones.get(k) === 1) take(p, one(byPhone.get(k)), "phone");
  }
  for (const p of plan) {
    if (!p.phone && p.email && planEmails.get(p.email) === 1) take(p, one(byEmail.get(p.email)), "email");
  }
}

// ---------------------------------------------------------------------------------------------
// What a run would do
// ---------------------------------------------------------------------------------------------

export interface CfGhlSummary {
  clients: { new: number; updated: number; linked: number };
  /** Quotes from Customer Factor's estimates. */
  quotes: { new: number; updated: number };
  /** Quotes from GoHighLevel's deals. */
  deals: { new: number; updated: number };
  /**
   * GHL's won deals made on or after June 1, 2026, per brand: how many and what they're worth. The
   * sales board's Closed-Won column for "Since June 1, 2026" shows the same, so it can be checked
   * against GoHighLevel's own numbers.
   */
  won_since_tracking: Record<Brand, { deals: number; value: number }>;
  jobs: { new: number; updated: number };
  /** CF's jobs booked after today: new here, already here, and moved to another day by CF. */
  upcoming_jobs: { new: number; updated: number; moved: number };
  requests: { new: number; updated: number };
  left_out: CfGhlPlan["left_out"];
  mixed_status_quotes: number;
  problems: string[];
}

/** New and already-here counts: `known` holds the source IDs of the quotes, jobs and requests already in the app. */
export function summarizeCfGhlPlan(plan: CfGhlPlan, known: ReadonlySet<string> = new Set()): CfGhlSummary {
  const split = (list: ReadonlyArray<{ source_id: string }>) => {
    const updated = list.filter((x) => known.has(x.source_id)).length;
    return { new: list.length - updated, updated };
  };
  const deals = plan.quotes.filter((q) => q.source_id.startsWith(DEAL_QUOTE_PREFIX));
  return {
    clients: {
      new: plan.clients.filter((c) => !c.id).length,
      updated: plan.clients.filter((c) => c.id && c.owned).length,
      linked: plan.clients.filter((c) => c.id && !c.owned).length,
    },
    quotes: split(plan.quotes.filter((q) => !q.source_id.startsWith(DEAL_QUOTE_PREFIX))),
    deals: split(deals),
    won_since_tracking: wonSinceTracking(deals),
    jobs: split(plan.jobs),
    upcoming_jobs: {
      new: plan.upcoming_jobs.filter((j) => !known.has(j.source_id) && !j.moved_from).length,
      updated: plan.upcoming_jobs.filter((j) => known.has(j.source_id)).length,
      moved: plan.upcoming_jobs.filter((j) => !known.has(j.source_id) && j.moved_from).length,
    },
    requests: split(plan.requests),
    left_out: plan.left_out,
    mixed_status_quotes: plan.mixed_status_quotes,
    problems: plan.problems,
  };
}

/** The won deals made on or after TRACKING_STARTED, per brand: how many, and their value to the cent. */
export function wonSinceTracking(quotes: readonly PlanQuote[]): Record<Brand, { deals: number; value: number }> {
  const out: Record<Brand, { deals: number; value: number }> = { washing: { deals: 0, value: 0 }, lights: { deals: 0, value: 0 } };
  for (const q of quotes) {
    if (!q.source_id.startsWith(DEAL_QUOTE_PREFIX) || q.status !== "approved" || q.created_on < TRACKING_STARTED) continue;
    out[q.brand].deals++;
    out[q.brand].value = Math.round((out[q.brand].value + q.lines.reduce((s, l) => s + l.quantity * l.unit_price, 0)) * 100) / 100;
  }
  return out;
}

/** Which of the night's files a file is, by its name (a folder's path in front of it is fine). Null for any other file. */
export function cfGhlFileName(name: string): CfGhlFileName | null {
  const base = name.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return (CF_GHL_FILES as readonly string[]).includes(base) ? (base as CfGhlFileName) : null;
}

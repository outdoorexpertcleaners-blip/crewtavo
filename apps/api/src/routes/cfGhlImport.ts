/**
 * Customer Factor + GoHighLevel, mirrored every night (core/cfGhlImport.ts reads the files,
 * import_cf_ghl in 202612010001001_cf_ghl_import.sql applies them quietly). Settings → Your data.
 *
 *   POST   /api/import/cf-ghl              the night's files: { files: { "cf-customers.csv": "…", … },
 *                                          dry_run } as JSON, or each file as a multipart field.
 *                                          A dry run (dry_run=true, in the body or the address)
 *                                          says what would come in and writes nothing. Quotes are
 *                                          counted apart: "quotes" from CF's estimates, "deals"
 *                                          from GHL's deals, and "won_since_tracking" adds up GHL's
 *                                          won deals since June 1, 2026 per brand, to check the
 *                                          sales board against GHL. "upcoming_jobs" are CF's
 *                                          jobs booked after today, on the schedule here
 *                                          (new, kept up to date, moved, and "closed": called
 *                                          off because CF no longer has them).
 *   GET    /api/import/cf-ghl/key          whether the business has a nightly import key, its last
 *                                          4 characters and when it was last used
 *   POST   /api/import/cf-ghl/key          a new key (any old one stops working), shown this once
 *   DELETE /api/import/cf-ghl/key          turns the key off
 *
 * The import is an owner's or admin's, signed in, or the office Mac's with the import key
 * ("Authorization: Bearer oei_…"). The key is only ever checked here: it opens nothing else, and only
 * for its own business. Only its SHA-256 hash is kept. Managing the key is the owner's.
 */
import { ADMINS } from "@crewtavo/core";
import { CF_UPCOMING_JOB_PREFIX, cfGhlFileName, missingCfGhlFiles, planCfGhlImport, summarizeCfGhlPlan, type CfGhlExistingClient, type CfGhlFiles, type CfGhlPlan } from "@crewtavo/core/cfGhlImport";
import { isDealQuote } from "@crewtavo/core/salesDates";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv, Env } from "../env";
import { bearerToken, requireCompany, requireUser } from "../lib/auth";
import { toBase64Url } from "../lib/crypto";
import { dbError, HttpError } from "../lib/http";
import { allow } from "../lib/limit";
import { sha256Hex } from "../lib/recovery";
import { adminClient } from "../lib/supabase";

export const cfGhlImport = new Hono<AppEnv>();

/** What an import key starts with, so it's told from a sign-in token at a glance. */
export const IMPORT_KEY_PREFIX = "oei_";
/** Imports a business may run an hour: the nightly one, and a few by hand. */
const IMPORTS_PER_HOUR = 12;
/** The biggest file read (the night's files are ~5 MB together; app.ts allows 40 MB for the lot). */
const MAX_FILE = 20 * 1024 * 1024;
/** Rows per call to the database. */
const BATCH = 400;

const isImportKey = (token: string | null): token is string => Boolean(token?.startsWith(IMPORT_KEY_PREFIX));

/**
 * Who's importing: the office Mac with the business's import key, or an owner or admin signed in.
 * A wrong key is refused outright (it never falls through to a sign-in), and tries are counted.
 */
const importer = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!isImportKey(token)) {
    await requireUser(c, async () => {
      await requireCompany(ADMINS)(c, next);
    });
    return;
  }
  if (!(await allow(c.env, `import-key:${c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"}`, 30, 3600))) {
    throw new HttpError(429, "Too many tries. Wait an hour and try again.");
  }
  const admin = adminClient(c.env);
  const { data, error } = await admin.from("import_keys").select("id, company_id").eq("key_hash", await sha256Hex(token)).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(401, "That import key isn't right, or it was turned off. Make a new one in Settings → Your data.");
  c.set("companyId", data.company_id);
  c.set("userId", "");
  c.set("importKeyId", data.id);
  await next();
});

/** The night's files, from JSON ({files: {name: text}}) or a multipart form (a field per file). */
async function readFiles(c: Context<AppEnv>): Promise<{ files: CfGhlFiles; dryRun: boolean; ignored: string[] }> {
  const files: Record<string, string> = {};
  const ignored: string[] = [];
  let dryRun = /^(1|true|yes)$/i.test(c.req.query("dry_run") ?? "");
  const take = (name: string, text: string) => {
    const known = cfGhlFileName(name);
    if (!known) return void ignored.push(name.split(/[\\/]/).pop() ?? name);
    if (text.length > MAX_FILE) throw new HttpError(413, `${known} is too large to bring in.`);
    files[known] = text;
  };
  const type = c.req.header("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await c.req.formData();
    for (const [field, value] of form.entries()) {
      if (field === "dry_run") dryRun = /^(1|true|yes)$/i.test(String(value));
      else if (typeof value === "string") take(field, value);
      else take(value.name || field, await value.text());
    }
  } else {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new HttpError(400, "Send the files as JSON ({files: {…}}) or as a form.");
    }
    const b = body && typeof body === "object" ? (body as { files?: unknown; dry_run?: unknown }) : {};
    if (b.dry_run === true) dryRun = true;
    if (!b.files || typeof b.files !== "object" || Array.isArray(b.files)) throw new HttpError(400, "Send the files as {files: {\"cf-customers.csv\": \"…\", …}}.");
    for (const [name, text] of Object.entries(b.files as Record<string, unknown>)) {
      if (typeof text !== "string") throw new HttpError(400, `${name} should be the file's text.`);
      take(name, text);
    }
  }
  if (!Object.keys(files).length) throw new HttpError(400, "None of those is a Customer Factor or GoHighLevel backup file (cf-customers.csv, ghl-contacts.json and the rest).");
  return { files: files as CfGhlFiles, dryRun, ignored };
}

/** Today where the business is (YYYY-MM-DD), and its time zone (for the day each GHL deal was made). */
async function companyToday(env: Env, companyId: string): Promise<{ today: string; timeZone: string | undefined }> {
  const { data } = await adminClient(env).from("companies").select("timezone").eq("id", companyId).maybeSingle();
  try {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: data?.timezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    return { today, timeZone: data?.timezone || undefined };
  } catch {
    return { today: new Date().toISOString().slice(0, 10), timeZone: undefined };
  }
}

/** Every row of a query, a page at a time. */
async function everyRow<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw dbError(error);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

/** The plan for this business, from the files and what it has already. */
async function planFor(env: Env, companyId: string, files: CfGhlFiles) {
  const admin = adminClient(env);
  const [existing, services, quotes, deals, jobs, requests, zone] = await Promise.all([
    everyRow((a, b) => admin.from("clients").select("id, phone, email, custom_fields").eq("company_id", companyId).order("id").range(a, b)),
    everyRow((a, b) => admin.from("services").select("name").eq("company_id", companyId).order("id").range(a, b)),
    everyRow((a, b) => admin.from("quotes").select("source_id").eq("company_id", companyId).like("source_id", "cf:%").order("id").range(a, b)),
    everyRow((a, b) => admin.from("quotes").select("source_id").eq("company_id", companyId).like("source_id", "ghl:%").order("id").range(a, b)),
    everyRow((a, b) => admin.from("jobs").select("source_id, status").eq("company_id", companyId).like("source_id", "cf:%").order("id").range(a, b)),
    everyRow((a, b) => admin.from("requests").select("source_id").eq("company_id", companyId).like("source_id", "ghl:%").order("id").range(a, b)),
    companyToday(env, companyId),
  ]);
  const plan = planCfGhlImport(files, {
    today: zone.today,
    timeZone: zone.timeZone,
    existing: existing as unknown as CfGhlExistingClient[],
    priceList: services.map((s) => s.name),
    // The upcoming CF jobs still on here, so one CF moved to another day moves here too.
    upcoming: jobs.filter((j) => j.status === "active" && j.source_id?.startsWith(CF_UPCOMING_JOB_PREFIX)).map((j) => j.source_id!),
  });
  const known = new Set([...quotes, ...deals, ...jobs, ...requests].map((r) => r.source_id).filter((s): s is string => Boolean(s)));
  return { plan, known };
}

interface Tally { new: number; updated: number; unchanged: number; failed: number }

/**
 * Applies the plan: clients first (for their ids), then CF's estimates and GHL's deals (both quotes,
 * counted apart), jobs and requests, then the leads whose deals moved on and the deals GHL no longer has.
 */
async function applyPlan(env: Env, companyId: string, plan: CfGhlPlan) {
  const admin = adminClient(env);
  const problems: string[] = [];
  const run = async (kind: "clients" | "quotes" | "jobs" | "upcoming_jobs" | "requests", rows: Array<Record<string, unknown>>) => {
    const tally: Tally = { new: 0, updated: 0, unchanged: 0, failed: 0 };
    const ids = new Map<string, string>();
    for (let i = 0; i < rows.length; i += BATCH) {
      const { data, error } = await admin.rpc("import_cf_ghl", { p_company: companyId, p_kind: kind, p_rows: rows.slice(i, i + BATCH) as never });
      if (error) throw dbError(error);
      for (const r of (Array.isArray(data) ? data : []) as Array<{ source_id: string; id?: string; new?: boolean; changed?: boolean; error?: string }>) {
        if (r.error || !r.id) {
          tally.failed++;
          problems.push(`${r.source_id}: ${r.error ?? "didn't come in"}`);
          continue;
        }
        ids.set(r.source_id, r.id);
        if (r.new) tally.new++;
        else if (r.changed) tally.updated++;
        else tally.unchanged++;
      }
    }
    return { tally, ids };
  };
  const clients = await run("clients", plan.clients.map(({ matched_by: _, owned: __, ...c }) => c));
  const withClient = <T extends { client_source_id: string }>(list: readonly T[]) =>
    list.flatMap(({ client_source_id, ...rest }) => {
      const client_id = clients.ids.get(client_source_id);
      return client_id ? [{ ...rest, client_id }] : [];
    });
  const quotes = await run("quotes", withClient(plan.quotes.filter((q) => !isDealQuote(q.source_id))));
  const deals = await run("quotes", withClient(plan.quotes.filter((q) => isDealQuote(q.source_id))));
  // Done work first: a job whose day passed takes over its upcoming one (import_cf_ghl's jobs).
  const jobs = await run("jobs", withClient(plan.jobs));
  const upcoming = await run("upcoming_jobs", withClient(plan.upcoming_jobs));
  // An upcoming job CF no longer has is called off here. Only with CF's jobs file in hand: without
  // it, every upcoming job would look gone.
  let upcomingClosed = 0;
  if (plan.has_cf_jobs) {
    const { data, error } = await admin.rpc("import_cf_ghl", { p_company: companyId, p_kind: "close_upcoming", p_rows: plan.upcoming_jobs.map((j) => j.source_id) });
    if (error) throw dbError(error);
    upcomingClosed = Number((data as { closed?: number } | null)?.closed ?? 0);
  }
  const requests = await run("requests", withClient(plan.requests));
  let closed = 0;
  if (plan.has_deals) {
    const { data, error } = await admin.rpc("import_cf_ghl", { p_company: companyId, p_kind: "close_requests", p_rows: plan.requests.map((r) => r.source_id) });
    if (error) throw dbError(error);
    closed = Number((data as { closed?: number } | null)?.closed ?? 0);
  }
  // A deal GHL no longer has (deleted, its contact now a test, or back at a lead stage): its quote is
  // archived, so the board keeps GHL's numbers. Brought back if the deal turns up again.
  let dealsClosed = 0;
  if (plan.has_deals) {
    const ids = plan.quotes.filter((q) => isDealQuote(q.source_id)).map((q) => q.source_id);
    const { data, error } = await admin.rpc("import_cf_ghl", { p_company: companyId, p_kind: "close_deals", p_rows: ids });
    if (error) throw dbError(error);
    dealsClosed = Number((data as { closed?: number } | null)?.closed ?? 0);
  }
  return {
    clients: clients.tally, quotes: quotes.tally, deals: { ...deals.tally, closed: dealsClosed }, jobs: jobs.tally,
    upcoming_jobs: { ...upcoming.tally, closed: upcomingClosed }, requests: { ...requests.tally, closed }, problems,
  };
}

cfGhlImport.post("/import/cf-ghl", importer, async (c) => {
  const companyId = c.var.companyId;
  if (!(await allow(c.env, `cf-ghl-import:${companyId}`, IMPORTS_PER_HOUR, 3600))) {
    throw new HttpError(429, "That's a lot of imports this hour. Wait a while and try again.");
  }
  const { files, dryRun, ignored } = await readFiles(c);
  // A night when CF or GHL's backup failed brings only some of the files: brought in, GHL's contacts
  // would stand in for CF's records and every open lead would look closed. So it waits for a full set.
  const missing = missingCfGhlFiles(files);
  if (!dryRun && missing.length) {
    throw new HttpError(422, `Nothing was brought in: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing or empty. A night's backup needs all of them.`);
  }
  const started = Date.now();
  const { plan, known } = await planFor(c.env, companyId, files);
  const summary = summarizeCfGhlPlan(plan, known);
  const base = { files: Object.keys(files), missing, ignored, left_out: summary.left_out, mixed_status_quotes: summary.mixed_status_quotes, won_since_tracking: summary.won_since_tracking };
  if (dryRun) {
    return c.json({ dry_run: true, ...base, clients: summary.clients, quotes: summary.quotes, deals: summary.deals, jobs: summary.jobs, upcoming_jobs: summary.upcoming_jobs, requests: summary.requests, problems: summary.problems });
  }
  const applied = await applyPlan(c.env, companyId, plan);
  const keyId = c.var.importKeyId;
  if (keyId) await adminClient(c.env).from("import_keys").update({ last_used_at: new Date().toISOString() }).eq("id", keyId);
  return c.json({
    dry_run: false, ...base,
    clients: { ...applied.clients, linked: summary.clients.linked },
    quotes: applied.quotes, deals: applied.deals, jobs: applied.jobs, upcoming_jobs: { ...applied.upcoming_jobs, moved: summary.upcoming_jobs.moved }, requests: applied.requests,
    problems: [...summary.problems, ...applied.problems],
    seconds: Math.round((Date.now() - started) / 100) / 10,
  });
});

// ---------------------------------------------------------------------------------------------
// The nightly import key (the owner's)
// ---------------------------------------------------------------------------------------------

const OWNER = ["owner"] as const;

cfGhlImport.get("/import/cf-ghl/key", requireUser, requireCompany(OWNER), async (c) => {
  const { data, error } = await adminClient(c.env).from("import_keys").select("hint, created_at, last_used_at").eq("company_id", c.var.companyId).maybeSingle();
  if (error) throw dbError(error);
  return c.json({ key: data ? { hint: data.hint, created_at: data.created_at, last_used_at: data.last_used_at } : null });
});

cfGhlImport.post("/import/cf-ghl/key", requireUser, requireCompany(OWNER), async (c) => {
  const key = IMPORT_KEY_PREFIX + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const row = { company_id: c.var.companyId, key_hash: await sha256Hex(key), hint: key.slice(-4), created_by: c.var.userId, created_at: new Date().toISOString(), last_used_at: null };
  const { error } = await adminClient(c.env).from("import_keys").upsert(row, { onConflict: "company_id" });
  if (error) throw dbError(error);
  return c.json({ key, hint: row.hint, created_at: row.created_at }, 201);
});

cfGhlImport.delete("/import/cf-ghl/key", requireUser, requireCompany(OWNER), async (c) => {
  const { error } = await adminClient(c.env).from("import_keys").delete().eq("company_id", c.var.companyId);
  if (error) throw dbError(error);
  return c.json({ ok: true });
});

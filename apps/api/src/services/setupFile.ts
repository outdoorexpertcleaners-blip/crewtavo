/**
 * The setup file (core setupFile.ts): the business's whole setup as one JSON file, made on one site
 * and brought in on another (routes/setupFile.ts), so the owner copies the test site's setup to the
 * live site without a password or a key passing through anyone.
 *
 * Making it (buildSetupFile) reads each area as it's kept and writes it in a form that doesn't
 * depend on this site: things point at each other by name (a quote template's lines name their
 * price list item, a document style names its contract sections), never by this site's ids, and
 * each picture is carried inside the file, named by its SHA-256.
 *
 * Bringing it in (previewSetup, applySetup) reads the other site's setup the same way and compares
 * the two, thing by thing, matched by name: what isn't there is added, what's different is updated
 * in place, and what's the same is left alone, so bringing the same file in twice changes nothing
 * the second time. Nothing the file doesn't have is removed. It never writes what the file can't
 * carry: connections and their keys, Settings → Sending, the team, customers and their records, the
 * next numbers. A sequence or automation rule new to the site arrives turned off, and a file can't
 * turn one on; one the site already has keeps its on or off (turning it off would end every client's
 * run through it for good: services/sequences.ts and automations.ts stop a run whose sequence or
 * rule is off), and a sequence clients are partway through keeps its steps. A setting that charges
 * clients or sends to them by itself (core SETUP_SETTINGS_GUARDED) is never turned on by a file.
 * What the app guards with an extra area (website forms: Apps; automations: Automations, and Subs
 * or Invoices for some kinds) needs it here too. Every write is one this code spells out, column by column, so a hand-edited file can change
 * only what a setup file holds. Nothing here sends anything.
 *
 * Each thing is written on its own: one the database turns down is reported with its reason, and the
 * rest still come in. A thing made of several rows (a quote template's options and lines, a price
 * list item's materials) gets its new rows first and loses its old ones only once those are in, so
 * a failure part way leaves it as it was.
 */
import { createHash } from "node:crypto";
import { validateRule, type Action, type Condition } from "@crewtavo/core/automations";
import { isTimeZoneName } from "@crewtavo/core";
import { templateSettings, LETTERHEAD_MAX_PIXELS, type TemplateSettings } from "@crewtavo/core/documents";
import { CHECKLIST_ITEM_TYPES, INTAKE_FORM_KINDS, normalizeChecklist, normalizeIntakeForm } from "@crewtavo/core/forms";
import { currencyOffered } from "@crewtavo/core/money";
import { PACKAGE_LIMITS } from "@crewtavo/core/presets";
import { proposalPictures, proposalSettings, PROPOSAL_BRANDS, type ProposalSettings } from "@crewtavo/core/proposal";
import { ON_REPLY, SEQUENCE_TRIGGERS, sendWindow, sequenceSteps } from "@crewtavo/core/sequences";
import {
  SETUP_AREAS,
  SETUP_FILE_FORMAT,
  SETUP_FILE_MAX_BYTES,
  SETUP_FILE_VERSION,
  SETUP_SETTINGS,
  SETUP_SETTINGS_GUARDED,
  SETUP_SETTINGS_KEYS,
  setupAreaLabel,
  type SetupArea,
  type SetupAreaReport,
  type SetupReport,
  type SetupSettingsKey,
} from "@crewtavo/core/setupFile";
import { z } from "zod";
import { dbError, friendlyIssue, HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";
import { saveLetterheadPicture } from "./letterhead";
import { isPng, LOGO_MAX_BYTES, setLogo } from "./logo";
import { isJpeg, jpegSize, PACKAGE_PICTURE_MAX_BYTES } from "./packagePictures";
import { PROPOSAL_PICTURE_MAX_BYTES, proposalSchema, saveProposal, saveProposalPicture } from "./proposal";
import { newFormKey } from "./websiteForms";

// ---------------------------------------------------------------------------------------------
// The file's shape, as it's checked when it comes in
// ---------------------------------------------------------------------------------------------

/** A picture's name in the file: the SHA-256 of its bytes, so it's in the file once however often it's used. */
const PICTURE_REF = /^[0-9a-f]{64}$/;
/** The largest picture any area keeps (a proposal picture), so nothing bigger is even read. */
const PICTURE_MAX_BYTES = Math.max(PROPOSAL_PICTURE_MAX_BYTES, PACKAGE_PICTURE_MAX_BYTES, LOGO_MAX_BYTES, 1_400_000);

const text = (max: number) => z.string().max(max);
const maybeText = (max: number) => z.string().max(max).nullable();
const name = (max: number) => z.string().trim().min(1, "Every one needs a name.").max(max);
const amount = z.number().finite().min(-1_000_000_000).max(1_000_000_000);
const whole = z.number().int().min(-1_000_000).max(1_000_000);
const ref = z.string().regex(PICTURE_REF, "A picture in the file is named wrongly.");
const brand = z.enum(["washing", "lights"]).nullable();
/** Kept as it is in the database's own jsonb: the app reads it with its own defaults, as it does what it saved itself. */
const json = z.unknown();

const pictureSchema = z.object({ type: z.enum(["png", "jpeg"]), data: z.string().max(Math.ceil(PICTURE_MAX_BYTES / 3) * 4 + 4).regex(/^[A-Za-z0-9+/]*={0,2}$/, "A picture in the file is damaged.") });

const companySchema = z.object({
  name: text(200),
  phone: maybeText(40),
  email: maybeText(200),
  website: maybeText(500),
  address: z.record(z.string().max(40), z.string().max(200)).refine((a) => Object.keys(a).length <= 10, "The address has too many lines."),
  timezone: z.string().max(80).refine(isTimeZoneName, "The time zone isn't one the app knows."),
  currency: z.string().max(3).refine(currencyOffered, "The currency isn't one the app offers."),
});

const materialSchema = z.object({
  supplier: text(80),
  item_number: text(80),
  name: text(300),
  uom: text(20),
  uom_name: maybeText(80),
  per_unit: amount,
  length_ft: amount.nullable(),
  unit_price: amount.nullable(),
  price_note: maybeText(500),
});

const serviceSchema = z.object({
  name: name(200),
  description: maybeText(20_000),
  category: maybeText(200),
  unit: text(40),
  unit_price: amount,
  unit_cost: amount.nullable(),
  labor_cost: amount.nullable(),
  taxable: z.boolean(),
  formula: maybeText(2000),
  formula_target: z.enum(["quantity", "unit_price"]),
  active: z.boolean(),
  sort: whole,
  add_to_every_job: z.boolean(),
  default_depth_in: amount.nullable(),
  picture: ref.nullable(),
  materials: z.array(materialSchema).max(100),
});

const customFieldSchema = z.object({
  record_type: z.enum(["client", "property", "job", "quote", "invoice"]),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, "A custom field's key is spelled wrongly."),
  label: name(80),
  type: z.enum(["text", "number", "date", "choice", "yes_no"]),
  choices: z.array(text(200)).max(50),
  show_on_pdf: z.boolean(),
  show_in_portal: z.boolean(),
  sort: whole,
  archived: z.boolean(),
});

const sectionSchema = z.object({ title: name(120), body: text(20_000), place: z.enum(["signatures", "terms"]), initials: z.boolean(), sort: whole });

const letterheadSchema = z.object({
  picture: ref,
  width: z.number().int().min(1).max(LETTERHEAD_MAX_PIXELS),
  height: z.number().int().min(1).max(LETTERHEAD_MAX_PIXELS),
  full_sheet: z.literal(true).optional(),
});

const documentStyleSchema = z.object({
  name: name(80),
  is_default: z.boolean(),
  // Read with the app's own defaults (core templateSettings); its sections by title, its letterhead as pictures in the file.
  settings: z.record(z.string(), json).and(
    z.object({ sections: z.array(text(120)).max(50), invoice_sections: z.array(text(120)).max(50), letterhead_header: letterheadSchema.nullable(), letterhead_footer: letterheadSchema.nullable() }),
  ),
});

const lineSchema = z.object({
  name: name(500),
  description: maybeText(20_000),
  quantity: amount,
  unit: text(40),
  unit_price: amount,
  unit_cost: amount.nullable(),
  unit_labor_cost: amount.nullable(),
  material_cost: amount.nullable(),
  materials: json,
  parts: json,
  formula: maybeText(2000),
  taxable: z.boolean(),
  optional: z.boolean(),
  selected: z.boolean(),
  option_group: maybeText(200),
  /** Which of the template's options it's on (its place in `options`), or none. */
  option: z.number().int().min(0).max(2).nullable(),
  /** Its price list item, by name. */
  service: maybeText(200),
});

const optionSchema = z.object({
  name: name(PACKAGE_LIMITS.name),
  tier: maybeText(PACKAGE_LIMITS.tier),
  style: text(40),
  highlights: z.array(text(PACKAGE_LIMITS.highlightChars)).max(PACKAGE_LIMITS.highlights),
  warranty: text(PACKAGE_LIMITS.warranty),
  sections: z.array(text(120)).max(50),
});

const quoteTemplateSchema = z.object({
  title: name(200),
  message: maybeText(20_000),
  discount_amount: amount,
  tax_rate: amount,
  deposit_amount: amount,
  deposit_percent: amount.nullable(),
  brand,
  work_kind: maybeText(40),
  recurrence_rule: maybeText(500),
  active_months: z.array(z.number().int().min(1).max(12)).max(12).nullable(),
  payment_schedule: json,
  custom_fields: z.record(z.string().max(60), json),
  sections: z.array(text(120)).max(50),
  document_style: maybeText(80),
  shown_option: z.number().int().min(0).max(2).nullable(),
  options: z.array(optionSchema).max(3),
  lines: z.array(lineSchema).max(500),
  /** The "Add to every job" price list items, by name, the office took off this template, so its quotes leave them off too. */
  every_job_left_off: z.array(text(200)).max(500).default([]),
});

const checklistSchema = z.object({
  name: name(200),
  items: z.array(z.object({ key: text(80).optional(), label: text(500), type: z.enum(CHECKLIST_ITEM_TYPES), required: z.boolean().optional(), options: z.array(text(200)).max(50).nullable().optional() })).max(60),
  active: z.boolean(),
  every_job: z.boolean(),
  show_to_client: z.boolean(),
  work: z.array(text(80)).max(50),
  services: z.array(text(200)).max(500),
});

const bookingFormSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "A booking form's link is spelled wrongly."),
  name: name(200),
  kind: z.enum(INTAKE_FORM_KINDS),
  questions: z.array(z.object({ key: text(80).optional(), label: text(500), type: text(40), required: z.boolean().optional(), options: z.array(text(200)).max(50).nullable().optional() })).max(30),
  services: z.array(text(200)).max(500),
  service_area_zips: z.array(text(10)).max(500),
  slot_minutes: z.number().int().min(5).max(1440).nullable(),
  lead_time_days: z.number().int().min(0).max(365),
  max_per_day: z.number().int().min(1).max(1000).nullable(),
  requires_approval: z.boolean(),
  active: z.boolean(),
  brand,
  lead_source: maybeText(60),
  pick_time: z.boolean(),
});

const websiteFormSchema = z.object({
  name: name(80),
  email_to: z.array(z.string().email("A website form's email address isn't one.").max(200)).max(5),
  redirect_url: z.string().max(500).regex(/^https?:\/\//, "A website form's thank-you page must start with http:// or https://.").nullable(),
  allowed_sites: z.array(text(200)).max(10),
});

const sequenceSchema = z.object({
  name: name(200),
  brand,
  trigger: z.enum(SEQUENCE_TRIGGERS),
  on_reply: z.enum(ON_REPLY),
  send_window: json,
  steps: z.array(json).max(200),
  template_key: maybeText(80),
});

const ruleSchema = z.object({
  name: name(200),
  description: maybeText(2000),
  trigger: text(80),
  delay_minutes: z.number().int().min(0).max(525_600),
  conditions: z.array(json).max(20),
  actions: z.array(json).max(10),
  template_key: maybeText(80),
});

const fileSchema = z.object({
  format: z.literal(SETUP_FILE_FORMAT),
  version: z.number().int(),
  made_at: text(40),
  from: z.object({ name: text(200) }),
  company: companySchema.nullable().default(null),
  settings: z.record(z.string().max(80), json).default({}),
  logo: ref.nullable().default(null),
  proposal: proposalSchema.nullable().default(null),
  services: z.array(serviceSchema).max(2000).default([]),
  custom_fields: z.array(customFieldSchema).max(500).default([]),
  contract_sections: z.array(sectionSchema).max(500).default([]),
  document_templates: z.array(documentStyleSchema).max(100).default([]),
  quote_templates: z.array(quoteTemplateSchema).max(500).default([]),
  checklists: z.array(checklistSchema).max(500).default([]),
  booking_forms: z.array(bookingFormSchema).max(100).default([]),
  website_forms: z.array(websiteFormSchema).max(100).default([]),
  sequences: z.array(sequenceSchema).max(200).default([]),
  automations: z.array(ruleSchema).max(500).default([]),
  pictures: z.record(z.string(), pictureSchema).default({}),
});

export type SetupFile = z.infer<typeof fileSchema>;
type ServiceItem = z.infer<typeof serviceSchema>;
type CustomFieldItem = z.infer<typeof customFieldSchema>;
type SectionItem = z.infer<typeof sectionSchema>;
type DocumentStyleItem = { name: string; is_default: boolean; settings: PortableTemplate };
type QuoteTemplateItem = z.infer<typeof quoteTemplateSchema>;
type ChecklistItem = z.infer<typeof checklistSchema>;
type BookingFormItem = z.infer<typeof bookingFormSchema>;
type WebsiteFormItem = z.infer<typeof websiteFormSchema>;
type SequenceItem = z.infer<typeof sequenceSchema> & { enabled: boolean };
type RuleItem = z.infer<typeof ruleSchema> & { enabled: boolean };
type SetupPicture = z.infer<typeof pictureSchema>;
type Letterhead = z.infer<typeof letterheadSchema>;
type PortableTemplate = Omit<TemplateSettings, "letterhead_header" | "letterhead_footer"> & { letterhead_header: Letterhead | null; letterhead_footer: Letterhead | null };

/** The plain words for a file that isn't a setup file at all. */
export const NOT_A_SETUP_FILE = "That isn't a setup file. Choose the .json file made by Download setup file, under Settings → Your data on the other site.";
export const NEWER_SETUP_FILE = "This setup file was made by a newer version of the app. Update this site first, then bring it in.";
export const DAMAGED_PICTURE = "A picture in the setup file is damaged. Download the setup file again and bring that one in.";
export const MISSING_PICTURE = "The setup file is missing a picture it uses. Download the setup file again and bring that one in.";

const AREA_OF_FIELD: Record<string, string> = { company: "company details", settings: "settings", logo: "logo", proposal: "Big Proposal", pictures: "pictures" };

/**
 * A setup file as sent, read and checked: its shape, every picture's bytes against its name, and
 * that every picture it uses is in it. Anything wrong is a 400 in plain words.
 */
export function readSetupFile(raw: string): SetupFile {
  if (raw.length > SETUP_FILE_MAX_BYTES) throw new HttpError(413, tooLarge());
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, NOT_A_SETUP_FILE);
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || (body as Record<string, unknown>).format !== SETUP_FILE_FORMAT) throw new HttpError(400, NOT_A_SETUP_FILE);
  const version = (body as Record<string, unknown>).version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) throw new HttpError(400, NOT_A_SETUP_FILE);
  if (version > SETUP_FILE_VERSION) throw new HttpError(400, NEWER_SETUP_FILE);
  const parsed = fileSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field = String(issue.path[0] ?? "");
    const area = SETUP_AREAS.find((a) => a.key === field)?.label.toLowerCase() ?? AREA_OF_FIELD[field] ?? "contents";
    throw new HttpError(400, `The setup file's ${area} has a problem: ${friendlyIssue(issue).replace(/\.?$/, ".")} If it was changed by hand, download it again.`);
  }
  const file = parsed.data;
  for (const [key, picture] of Object.entries(file.pictures)) {
    if (!PICTURE_REF.test(key)) throw new HttpError(400, DAMAGED_PICTURE);
    const bytes = Buffer.from(picture.data, "base64");
    const kind = isPng(bytes) ? "png" : isJpeg(bytes) ? "jpeg" : null;
    if (kind !== picture.type || bytes.length > PICTURE_MAX_BYTES || sha256(bytes) !== key) throw new HttpError(400, DAMAGED_PICTURE);
  }
  if (usedPictures(file).some((r) => !file.pictures[r])) throw new HttpError(400, MISSING_PICTURE);
  return file;
}

const tooLarge = () => `That setup file is too large. A setup file can be up to ${Math.round(SETUP_FILE_MAX_BYTES / 1024 / 1024)} MB.`;

/** Every picture the file's contents name. */
function usedPictures(file: SetupFile): string[] {
  const proposal = file.proposal ? proposalPictures(file.proposal as ProposalSettings) : [];
  return [
    ...(file.logo ? [file.logo] : []),
    ...proposal,
    ...file.services.flatMap((s) => (s.picture ? [s.picture] : [])),
    ...file.document_templates.flatMap((t) => [t.settings.letterhead_header?.picture, t.settings.letterhead_footer?.picture].filter((p): p is string => Boolean(p))),
  ];
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Two things are the same when they are as JSON, whatever order their keys are in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** How things are matched by name: as people read it, so "House Washing " is "house washing". */
const nameKey = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** A database answer's rows, or its error in plain words. */
function rows<T>(result: { data: T[] | null; error: { message: string; code?: string } | null }): T[] {
  if (result.error) throw dbError(result.error);
  return result.data ?? [];
}
function done(result: { error: { message: string; code?: string } | null }) {
  if (result.error) throw dbError(result.error);
}

const num = (v: unknown): number => Number(v ?? 0);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const byOrder = <T extends { sort: number; name?: string; title?: string }>(a: T, b: T) => a.sort - b.sort || String(a.name ?? a.title ?? "").localeCompare(String(b.name ?? b.title ?? ""));

/**
 * The pictures one site keeps, read from storage as they're met: each stored path once, named by
 * the SHA-256 of its bytes. A picture whose file is gone is left out (the thing that used it travels
 * without it).
 */
class PictureBook {
  readonly pictures: Record<string, SetupPicture> = {};
  private readonly refs = new Map<string, string | null>();
  constructor(private readonly admin: Db) {}

  async ref(path: string | null | undefined): Promise<string | null> {
    if (!path) return null;
    if (this.refs.has(path)) return this.refs.get(path)!;
    const { data, error } = await this.admin.storage.from("files").download(path);
    let found: string | null = null;
    if (!error && data) {
      const bytes = new Uint8Array(await data.arrayBuffer());
      const type = isPng(bytes) ? "png" : isJpeg(bytes) ? "jpeg" : null;
      if (type && bytes.length <= PICTURE_MAX_BYTES) {
        found = sha256(bytes);
        this.pictures[found] = { type, data: Buffer.from(bytes).toString("base64") };
      }
    }
    this.refs.set(path, found);
    return found;
  }

  /** A path on this site that already holds the picture, in `folder` (proposal, services, letterhead): used rather than stored twice. */
  pathFor(picture: string, folder: string): string | null {
    for (const [path, r] of this.refs) if (r === picture && path.split("/")[1] === folder) return path;
    return null;
  }
}

/** One thing on the site already, as the file would hold it, with its id. */
interface Existing<T> {
  id: string;
  item: T;
  row: Record<string, any>;
}

/** What bringing in one thing would do, and how. */
interface Step {
  name: string;
  status: "add" | "change" | "same" | "bad";
  error?: string;
  write?: () => Promise<void>;
}

interface AreaPlan {
  steps: Step[];
  notes: string[];
}

interface Ctx {
  admin: Db;
  companyId: string;
  userId: string;
  permissions: readonly string[];
  file: SetupFile;
  book: PictureBook;
}

/**
 * Matches the file's things to the site's by `key`. Two with the same name are told apart by their
 * order (the second "Mulch" matches the second), so neither is lost.
 */
function match<T, E>(incoming: T[], existing: E[], key: (t: T) => string, existingKey: (e: E) => string): Array<{ item: T; found?: E }> {
  const pool = new Map<string, E[]>();
  for (const e of existing) pool.set(existingKey(e), [...(pool.get(existingKey(e)) ?? []), e]);
  return incoming.map((item) => {
    const list = pool.get(key(item));
    return { item, found: list?.shift() };
  });
}

/** The steps for things matched by name: add, update in place, or leave. */
function steps<T>(
  pairs: Array<{ item: T; found?: Existing<T> }>,
  label: (t: T) => string,
  write: (item: T, found?: Existing<T>) => Promise<void>,
  view: (t: T) => unknown = (t) => t,
): Step[] {
  return pairs.map(({ item, found }) => ({
    name: label(item),
    status: !found ? "add" : same(view(item), view(found.item)) ? "same" : "change",
    write: () => write(item, found),
  }));
}

/** A thing in the file that can't be brought in, said plainly. */
const bad = (name: string, error: string): Step => ({ name, status: "bad", error });

const errorWords = (error: unknown) =>
  error instanceof HttpError ? error.message : error instanceof Error && /^[A-Z].*[.!?]$/s.test(error.message) ? error.message : "Something went wrong saving it.";

// ---------------------------------------------------------------------------------------------
// Reading a site's setup (what the file holds, with each thing's id on this site)
// ---------------------------------------------------------------------------------------------

async function readCompany(admin: Db, companyId: string) {
  const { data, error } = await admin.from("companies").select("name, phone, email, website, address, timezone, currency, settings, trade_preset").eq("id", companyId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, "Company not found.");
  return data as { name: string; phone: string | null; email: string | null; website: string | null; address: Record<string, string> | null; timezone: string; currency: string; settings: Record<string, any> | null; trade_preset: string };
}

/** The company's details as the file holds them. */
const companyItem = (c: Awaited<ReturnType<typeof readCompany>>): NonNullable<SetupFile["company"]> => ({
  name: c.name,
  phone: c.phone ?? null,
  email: c.email ?? null,
  website: c.website ?? null,
  address: Object.fromEntries(Object.entries(c.address ?? {}).filter(([, v]) => typeof v === "string")) as Record<string, string>,
  timezone: c.timezone,
  currency: c.currency,
});

/**
 * A weather rule names its price list item by id; in the file it's by name (applies_to, which the
 * app matches by when there's no id). A rule whose item is gone applies to nothing, so it stays out
 * rather than becoming a rule for every job.
 */
function portableWeatherRules(value: unknown, serviceNames: Map<string, string>): unknown {
  if (!Array.isArray(value)) return value;
  return value.flatMap((rule) => {
    if (!rule || typeof rule !== "object") return [];
    const { service_id, ...rest } = rule as Record<string, unknown>;
    if (typeof service_id !== "string") return [rest];
    const named = serviceNames.get(service_id);
    if (named) return [{ ...rest, applies_to: named }];
    return rest.applies_to ? [rest] : [];
  });
}

/** The settings that travel, as the file holds them. */
function settingsItem(settings: Record<string, any>, serviceNames: Map<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of SETUP_SETTINGS_KEYS) {
    if (!(key in settings) || settings[key] === undefined) continue;
    if (key === "branding") {
      const color = settings.branding?.color;
      if (typeof color === "string") out.branding = { color };
    } else if (key === "weather_rules") {
      out.weather_rules = portableWeatherRules(settings.weather_rules, serviceNames);
    } else {
      out[key] = settings[key];
    }
  }
  return out;
}

/** The Big Proposal with each picture as its name in the file. */
async function proposalItem(book: PictureBook, settings: unknown): Promise<ProposalSettings> {
  const p = proposalSettings(settings);
  const brands = {} as ProposalSettings["brands"];
  for (const b of PROPOSAL_BRANDS) {
    const x = p.brands[b];
    const photos: string[] = [];
    for (const photo of x.photos) {
      const r = await book.ref(photo);
      if (r) photos.push(r);
    }
    brands[b] = { ...x, logo: await book.ref(x.logo), testimonials_picture: await book.ref(x.testimonials_picture), insurance_picture: await book.ref(x.insurance_picture), photos };
  }
  return { enabled: p.enabled, brands };
}

async function readServices(ctx: Pick<Ctx, "admin" | "companyId" | "book">): Promise<Array<Existing<ServiceItem>>> {
  const { admin, companyId, book } = ctx;
  const list = rows(
    await admin
      .from("services")
      .select("id, name, description, category, unit, unit_price, unit_cost, labor_cost, taxable, formula, formula_target, active, sort, add_to_every_job, default_depth_in, picture")
      .eq("company_id", companyId),
  ) as Array<Record<string, any>>;
  const materials = rows(
    await admin.from("service_materials").select("service_id, supplier, item_number, name, uom, uom_name, per_unit, length_ft, unit_price, price_note, sort").eq("company_id", companyId),
  ) as Array<Record<string, any>>;
  const out: Array<Existing<ServiceItem>> = [];
  for (const s of list) {
    out.push({
      id: s.id,
      row: s,
      item: {
        name: s.name,
        description: strOrNull(s.description),
        category: strOrNull(s.category),
        unit: s.unit ?? "ea",
        unit_price: num(s.unit_price),
        unit_cost: numOrNull(s.unit_cost),
        labor_cost: numOrNull(s.labor_cost),
        taxable: s.taxable !== false,
        formula: strOrNull(s.formula),
        formula_target: s.formula_target === "unit_price" ? "unit_price" : "quantity",
        active: s.active !== false,
        sort: num(s.sort),
        add_to_every_job: s.add_to_every_job === true,
        default_depth_in: numOrNull(s.default_depth_in),
        picture: await book.ref(s.picture),
        materials: materials
          .filter((m) => m.service_id === s.id)
          .sort((a, b) => num(a.sort) - num(b.sort))
          .map((m) => ({
            supplier: m.supplier ?? "",
            item_number: m.item_number,
            name: m.name,
            uom: m.uom,
            uom_name: strOrNull(m.uom_name),
            per_unit: num(m.per_unit),
            length_ft: numOrNull(m.length_ft),
            unit_price: numOrNull(m.unit_price),
            price_note: strOrNull(m.price_note),
          })),
      },
    });
  }
  return out.sort((a, b) => byOrder(a.item, b.item));
}

async function readCustomFields(admin: Db, companyId: string): Promise<Array<Existing<CustomFieldItem>>> {
  const list = rows(
    await admin.from("custom_field_definitions").select("id, record_type, key, label, type, choices, show_on_pdf, show_in_portal, sort, archived_at").eq("company_id", companyId),
  ) as Array<Record<string, any>>;
  return list
    .map((f) => ({
      id: f.id,
      row: f,
      item: {
        record_type: f.record_type,
        key: f.key,
        label: f.label,
        type: f.type,
        choices: f.choices ?? [],
        show_on_pdf: f.show_on_pdf === true,
        show_in_portal: f.show_in_portal === true,
        sort: num(f.sort),
        archived: Boolean(f.archived_at),
      } as CustomFieldItem,
    }))
    .sort((a, b) => a.item.record_type.localeCompare(b.item.record_type) || a.item.sort - b.item.sort || a.item.label.localeCompare(b.item.label));
}

async function readSections(admin: Db, companyId: string): Promise<Array<Existing<SectionItem>>> {
  const list = rows(await admin.from("contract_sections").select("id, title, body, place, initials, sort").eq("company_id", companyId)) as Array<Record<string, any>>;
  return list
    .map((s) => ({ id: s.id, row: s, item: { title: s.title, body: s.body ?? "", place: s.place === "signatures" ? "signatures" : "terms", initials: s.initials === true, sort: num(s.sort) } as SectionItem }))
    .sort((a, b) => a.item.place.localeCompare(b.item.place) || byOrder(a.item, b.item));
}

/** A document style's settings as the file holds them: sections by title, letterhead as pictures in the file. */
async function portableTemplate(book: PictureBook, raw: unknown, trade: string, sectionTitles: Map<string, string>): Promise<PortableTemplate> {
  const s = templateSettings(raw, trade);
  const picture = async (p: TemplateSettings["letterhead_header"]): Promise<Letterhead | null> => {
    const r = p ? await book.ref(p.path) : null;
    return p && r ? { picture: r, width: p.width, height: p.height, ...(p.full_sheet ? { full_sheet: true as const } : {}) } : null;
  };
  const titles = (ids: string[]) => ids.map((id) => sectionTitles.get(id)).filter((t): t is string => Boolean(t));
  return { ...s, sections: titles(s.sections), invoice_sections: titles(s.invoice_sections), letterhead_header: await picture(s.letterhead_header), letterhead_footer: await picture(s.letterhead_footer) };
}

async function readDocumentStyles(ctx: Pick<Ctx, "admin" | "companyId" | "book">, trade: string, sectionTitles: Map<string, string>): Promise<Array<Existing<DocumentStyleItem>>> {
  const list = rows(await ctx.admin.from("document_templates").select("id, name, is_default, settings").eq("company_id", ctx.companyId)) as Array<Record<string, any>>;
  const out: Array<Existing<DocumentStyleItem>> = [];
  for (const t of list) out.push({ id: t.id, row: t, item: { name: t.name, is_default: t.is_default === true, settings: await portableTemplate(ctx.book, t.settings, trade, sectionTitles) } });
  return out.sort((a, b) => a.item.name.localeCompare(b.item.name));
}

async function readQuoteTemplates(admin: Db, companyId: string, names: { services: Map<string, string>; sections: Map<string, string>; styles: Map<string, string> }): Promise<Array<Existing<QuoteTemplateItem>>> {
  const quotes = rows(
    await admin
      .from("quotes")
      .select("id, title, message, discount_amount, tax_rate, deposit_amount, deposit_percent, brand, work_kind, recurrence_rule, active_months, payment_schedule, custom_fields, section_ids, template_id, option_id, every_job_items_left_off")
      .eq("company_id", companyId)
      .eq("is_template", true),
  ) as Array<Record<string, any>>;
  if (!quotes.length) return [];
  const ids = quotes.map((q) => q.id);
  const options = rows(await admin.from("quote_options").select("id, quote_id, name, tier, style, highlights, warranty, section_ids, sort").eq("company_id", companyId).in("quote_id", ids)) as Array<Record<string, any>>;
  const lines = rows(
    await admin
      .from("quote_line_items")
      .select("quote_id, name, description, quantity, unit, unit_price, unit_cost, unit_labor_cost, material_cost, materials, parts, formula, taxable, optional, selected, option_group, option_id, service_id, sort")
      .eq("company_id", companyId)
      .in("quote_id", ids),
  ) as Array<Record<string, any>>;
  const titles = (list: unknown) => (Array.isArray(list) ? list.map((id) => names.sections.get(String(id))).filter((t): t is string => Boolean(t)) : []);
  return quotes
    .map((q) => {
      const own = options.filter((o) => o.quote_id === q.id).sort((a, b) => num(a.sort) - num(b.sort));
      const place = (id: unknown) => {
        const i = own.findIndex((o) => o.id === id);
        return i < 0 ? null : i;
      };
      return {
        id: q.id,
        row: q,
        item: {
          title: q.title,
          message: strOrNull(q.message),
          discount_amount: num(q.discount_amount),
          tax_rate: num(q.tax_rate),
          deposit_amount: num(q.deposit_amount),
          deposit_percent: numOrNull(q.deposit_percent),
          brand: q.brand === "washing" || q.brand === "lights" ? q.brand : null,
          work_kind: strOrNull(q.work_kind),
          recurrence_rule: strOrNull(q.recurrence_rule),
          active_months: Array.isArray(q.active_months) ? q.active_months : null,
          payment_schedule: q.payment_schedule ?? null,
          custom_fields: q.custom_fields && typeof q.custom_fields === "object" ? q.custom_fields : {},
          sections: titles(q.section_ids),
          every_job_left_off: (Array.isArray(q.every_job_items_left_off) ? q.every_job_items_left_off : [])
            .map((id: string) => names.services.get(id))
            .filter((n: string | undefined): n is string => Boolean(n))
            .sort(),
          document_style: q.template_id ? (names.styles.get(q.template_id) ?? null) : null,
          shown_option: place(q.option_id),
          options: own.map((o) => ({ name: o.name, tier: strOrNull(o.tier), style: o.style ?? "", highlights: o.highlights ?? [], warranty: o.warranty ?? "", sections: titles(o.section_ids) })),
          lines: lines
            .filter((l) => l.quote_id === q.id)
            .sort((a, b) => num(a.sort) - num(b.sort))
            .map((l) => ({
              name: l.name,
              description: strOrNull(l.description),
              quantity: num(l.quantity),
              unit: l.unit ?? "ea",
              unit_price: num(l.unit_price),
              unit_cost: numOrNull(l.unit_cost),
              unit_labor_cost: numOrNull(l.unit_labor_cost),
              material_cost: numOrNull(l.material_cost),
              materials: l.materials ?? null,
              parts: l.parts ?? null,
              formula: strOrNull(l.formula),
              taxable: l.taxable !== false,
              optional: l.optional === true,
              selected: l.selected !== false,
              option_group: strOrNull(l.option_group),
              option: place(l.option_id),
              service: l.service_id ? (names.services.get(l.service_id) ?? null) : null,
            })),
        } as QuoteTemplateItem,
      };
    })
    .sort((a, b) => a.item.title.localeCompare(b.item.title));
}

/** A checklist's items as the app saves them, without links to this site's guides. */
function checklistItems(items: unknown): ChecklistItem["items"] {
  if (!Array.isArray(items)) return [];
  return items.map((i: Record<string, any>) => ({
    key: typeof i?.key === "string" ? i.key : undefined,
    label: String(i?.label ?? ""),
    type: (CHECKLIST_ITEM_TYPES as readonly string[]).includes(i?.type) ? i.type : "check",
    required: i?.required === true,
    options: Array.isArray(i?.options) ? i.options.map(String) : undefined,
  }));
}

async function readChecklists(admin: Db, companyId: string, serviceNames: Map<string, string>): Promise<Array<Existing<ChecklistItem>>> {
  const list = rows(await admin.from("checklist_templates").select("id, name, items, active, every_job, show_to_client, work").eq("company_id", companyId)) as Array<Record<string, any>>;
  const links = rows(await admin.from("checklist_template_services").select("template_id, service_id").eq("company_id", companyId)) as Array<Record<string, any>>;
  return list
    .map((t) => ({
      id: t.id,
      row: t,
      item: {
        name: t.name,
        items: checklistItems(t.items),
        active: t.active !== false,
        every_job: t.every_job === true,
        show_to_client: t.show_to_client === true,
        work: Array.isArray(t.work) ? t.work : [],
        services: links
          .filter((l) => l.template_id === t.id)
          .map((l) => serviceNames.get(l.service_id))
          .filter((n): n is string => Boolean(n))
          .sort(),
      },
    }))
    .sort((a, b) => a.item.name.localeCompare(b.item.name));
}

/** A booking form's questions as the app saves them, when they read; else as they are. */
function bookingQuestions(form: { name: string; slug: string; service_area_zips: string[]; questions: unknown }): BookingFormItem["questions"] {
  const questions = Array.isArray(form.questions) ? (form.questions as BookingFormItem["questions"]) : [];
  try {
    return normalizeIntakeForm({ name: form.name || "Form", slug: form.slug, zips: [], questions: questions.map((q) => ({ ...q, label: String(q.label ?? "") })) }).questions.map((q) => ({
      key: q.key,
      label: q.label,
      type: q.type,
      required: q.required,
      ...(q.options ? { options: q.options } : {}),
    }));
  } catch {
    return questions;
  }
}

async function readBookingForms(admin: Db, companyId: string, serviceNames: Map<string, string>): Promise<Array<Existing<BookingFormItem>>> {
  const list = rows(
    await admin
      .from("intake_forms")
      .select("id, slug, name, kind, questions, service_ids, service_area_zips, slot_minutes, lead_time_days, max_per_day, requires_approval, active, brand, lead_source, pick_time")
      .eq("company_id", companyId),
  ) as Array<Record<string, any>>;
  return list
    .map((f) => ({
      id: f.id,
      row: f,
      item: {
        slug: f.slug,
        name: f.name,
        kind: f.kind,
        questions: bookingQuestions({ name: f.name, slug: f.slug, service_area_zips: f.service_area_zips ?? [], questions: f.questions }),
        services: (f.service_ids ?? []).map((id: string) => serviceNames.get(id)).filter((n: string | undefined): n is string => Boolean(n)),
        service_area_zips: f.service_area_zips ?? [],
        slot_minutes: numOrNull(f.slot_minutes),
        lead_time_days: num(f.lead_time_days),
        max_per_day: numOrNull(f.max_per_day),
        requires_approval: f.requires_approval === true,
        active: f.active !== false,
        brand: f.brand === "washing" || f.brand === "lights" ? f.brand : null,
        lead_source: strOrNull(f.lead_source),
        pick_time: f.pick_time === true,
      } as BookingFormItem,
    }))
    .sort((a, b) => a.item.slug.localeCompare(b.item.slug));
}

async function readWebsiteForms(admin: Db, companyId: string): Promise<Array<Existing<WebsiteFormItem>>> {
  // Contact forms only: a careers form belongs to the Careers app, which doesn't travel.
  const list = rows(await admin.from("website_forms").select("id, name, kind, email_to, redirect_url, allowed_sites").eq("company_id", companyId).eq("kind", "contact")) as Array<Record<string, any>>;
  return list
    .map((f) => ({ id: f.id, row: f, item: { name: f.name, email_to: f.email_to ?? [], redirect_url: strOrNull(f.redirect_url), allowed_sites: f.allowed_sites ?? [] } }))
    .sort((a, b) => a.item.name.localeCompare(b.item.name));
}

async function readSequences(admin: Db, companyId: string): Promise<Array<Existing<SequenceItem>>> {
  const list = rows(await admin.from("sequences").select("id, name, brand, trigger, on_reply, send_window, steps, template_key, enabled").eq("company_id", companyId)) as Array<Record<string, any>>;
  return list
    .map((s) => ({
      id: s.id,
      row: s,
      item: {
        name: s.name,
        brand: s.brand === "washing" || s.brand === "lights" ? s.brand : null,
        trigger: s.trigger,
        on_reply: s.on_reply,
        send_window: sendWindow(s.send_window),
        steps: sequenceSteps(s.steps),
        template_key: strOrNull(s.template_key),
        enabled: s.enabled === true,
      } as SequenceItem,
    }))
    .sort((a, b) => a.item.name.localeCompare(b.item.name));
}

/**
 * A rule's actions as the file holds them: the people on this site's team a notification went to by
 * name stay here, and one that went only to named people goes to the owners and admins wherever the
 * file is brought in, until people are chosen there.
 */
const portableActions = (actions: unknown): unknown[] =>
  Array.isArray(actions)
    ? actions.map((a) => {
        if (!a || typeof a !== "object" || (a as Action).type !== "notify") return a;
        const { user_ids: people, ...rest } = a as Extract<Action, { type: "notify" }>;
        return people?.length && !rest.roles?.length ? { ...rest, roles: ["owner", "admin"] } : rest;
      })
    : [];

async function readRules(admin: Db, companyId: string): Promise<Array<Existing<RuleItem>>> {
  const list = rows(await admin.from("automation_rules").select("id, name, description, trigger, delay_minutes, conditions, actions, template_key, enabled").eq("company_id", companyId)) as Array<Record<string, any>>;
  return list
    .map((r) => ({
      id: r.id,
      row: r,
      item: {
        name: r.name,
        description: strOrNull(r.description),
        trigger: r.trigger,
        delay_minutes: num(r.delay_minutes),
        conditions: Array.isArray(r.conditions) ? r.conditions : [],
        actions: portableActions(r.actions),
        template_key: strOrNull(r.template_key),
        enabled: r.enabled === true,
      } as RuleItem,
    }))
    .sort((a, b) => a.item.name.localeCompare(b.item.name));
}

/** Ids to names, for what refers to services, sections and document styles. */
const namesOf = <T>(list: Array<Existing<T>>, label: (t: T) => string) => new Map(list.map((e) => [e.id, label(e.item)]));
/** Names to ids on this site, as things are matched (the first of two with one name). */
function idsOf<T>(list: Array<Existing<T>>, label: (t: T) => string): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of list) if (!out.has(nameKey(label(e.item)))) out.set(nameKey(label(e.item)), e.id);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Making the file
// ---------------------------------------------------------------------------------------------

/**
 * The extra area a kind of automation rule needs, as the database's own restrictive policies say
 * (20261025007001_sub_offer_rules.sql, 20261101000100_autopay.sql): rules about subs' offers need
 * Subs, rules about autopay and saved cards need Invoices. The server writes with its own key, which
 * those policies don't stop, so the setup file checks the same thing itself.
 */
export function ruleNeeds(trigger: string): { permission: string; what: string } | null {
  if (trigger.startsWith("sub_offer.")) return { permission: "subs", what: "subs' offers" };
  if (trigger.startsWith("autopay.") || trigger.startsWith("payment_method.")) return { permission: "invoices", what: "autopay and saved cards" };
  return null;
}
const mayChangeRule = (trigger: string, permissions: readonly string[]) => {
  const needs = ruleNeeds(trigger);
  return !needs || permissions.includes(needs.permission);
};

/**
 * This business's setup, as a setup file. Too large to bring in anywhere is turned down here, in
 * plain words. `permissions` are the downloader's: what they can't see in the app (website forms
 * without Apps, rules about subs or autopay without Subs or Invoices) stays out of their file.
 * Left out, it means everyone's.
 */
export async function buildSetupFile(admin: Db, companyId: string, now = new Date(), permissions?: readonly string[]): Promise<SetupFile> {
  const may = (p: string) => !permissions || permissions.includes(p);
  const book = new PictureBook(admin);
  const ctx = { admin, companyId, book };
  const company = await readCompany(admin, companyId);
  const settings = (company.settings ?? {}) as Record<string, any>;
  const services = await readServices(ctx);
  const serviceNames = namesOf(services, (s) => s.name);
  const sections = await readSections(admin, companyId);
  const sectionTitles = namesOf(sections, (s) => s.title);
  const styles = await readDocumentStyles(ctx, company.trade_preset, sectionTitles);
  const file: SetupFile = {
    format: SETUP_FILE_FORMAT,
    version: SETUP_FILE_VERSION,
    made_at: now.toISOString(),
    from: { name: company.name },
    company: companyItem(company),
    settings: settingsItem(settings, serviceNames),
    logo: await book.ref(typeof settings.branding?.logo === "string" ? settings.branding.logo : null),
    proposal: await proposalItem(book, settings),
    services: services.map((s) => s.item),
    custom_fields: (await readCustomFields(admin, companyId)).map((f) => f.item),
    contract_sections: sections.map((s) => s.item),
    document_templates: styles.map((s) => s.item),
    quote_templates: (await readQuoteTemplates(admin, companyId, { services: serviceNames, sections: sectionTitles, styles: namesOf(styles, (s) => s.name) })).map((q) => q.item),
    checklists: (await readChecklists(admin, companyId, serviceNames)).map((c) => c.item),
    booking_forms: (await readBookingForms(admin, companyId, serviceNames)).map((f) => f.item),
    website_forms: may("apps") ? (await readWebsiteForms(admin, companyId)).map((f) => f.item) : [],
    // As they're set up, without on or off: a new one arrives turned off wherever the file goes.
    sequences: (await readSequences(admin, companyId)).map(({ item: { enabled: _on, ...s } }) => s as SequenceItem),
    automations: (await readRules(admin, companyId)).filter((r) => !permissions || mayChangeRule(r.item.trigger, permissions)).map(({ item: { enabled: _on, ...r } }) => r as RuleItem),
    pictures: book.pictures,
  };
  return file;
}

/** The file as it downloads, or a plain refusal when it's over what a site will take. */
export function setupFileJson(file: SetupFile): string {
  const body = JSON.stringify(file);
  if (Buffer.byteLength(body) > SETUP_FILE_MAX_BYTES) {
    throw new HttpError(
      413,
      `Your setup comes to ${Math.ceil(Buffer.byteLength(body) / 1024 / 1024)} MB with its pictures, more than the ${Math.round(SETUP_FILE_MAX_BYTES / 1024 / 1024)} MB a setup file can hold. Take a few photos off the Big Proposal and try again.`,
    );
  }
  return body;
}

// ---------------------------------------------------------------------------------------------
// Bringing it in: one plan per area, made against the site as it is when that area's turn comes
// ---------------------------------------------------------------------------------------------

/** A picture from the file, checked for what it's going to be, as that area's own upload checks it. */
function filePicture(ctx: Ctx, picture: string): SetupPicture {
  const p = ctx.file.pictures[picture];
  if (!p) throw new HttpError(400, MISSING_PICTURE);
  return p;
}

async function planCompany(ctx: Ctx): Promise<AreaPlan> {
  const incoming = ctx.file.company;
  if (!incoming) return { steps: [], notes: [] };
  const current = await readCompany(ctx.admin, ctx.companyId);
  const keepName = Boolean(current.name.trim());
  const view = (c: NonNullable<SetupFile["company"]>) => {
    const { name: _name, ...rest } = c;
    return keepName ? rest : c;
  };
  const step: Step = {
    name: "Phone, email, website, address, time zone and currency",
    status: same(view(incoming), view(companyItem(current))) ? "same" : "change",
    write: async () => {
      const patch = { phone: incoming.phone, email: incoming.email, website: incoming.website, address: incoming.address, timezone: incoming.timezone, currency: incoming.currency.toUpperCase() };
      done(await ctx.admin.from("companies").update(keepName ? patch : { ...patch, name: incoming.name.trim() || current.name }).eq("id", ctx.companyId));
    },
  };
  return { steps: [step], notes: keepName ? ["Your business name stays as it is on this site."] : [] };
}

async function planSettings(ctx: Ctx): Promise<AreaPlan> {
  const notes: string[] = [];
  const allowed = new Set<string>(SETUP_SETTINGS_KEYS);
  const incomingKeys = Object.keys(ctx.file.settings);
  const left = incomingKeys.filter((k) => !allowed.has(k));
  if (left.length) notes.push(`${left.length === 1 ? "1 setting" : `${left.length} settings`} in the file ${left.length === 1 ? "isn't one" : "aren't ones"} a setup file brings in, so ${left.length === 1 ? "it was" : "they were"} left out.`);
  let keys = incomingKeys.filter((k): k is SetupSettingsKey => allowed.has(k));
  // Switching website forms on is an app being installed: for those who install apps.
  if (keys.includes("website_forms") && !ctx.permissions.includes("apps")) {
    keys = keys.filter((k) => k !== "website_forms");
    notes.push("Website forms switched on is left as it is: your role doesn't install apps.");
  }
  const company = await readCompany(ctx.admin, ctx.companyId);
  const services = await readServices(ctx);
  const current = settingsItem((company.settings ?? {}) as Record<string, any>, namesOf(services, (s) => s.name));
  // One that charges clients or sends to them by itself is never turned on from a file: it stays off here.
  keys = keys.filter((key) => {
    const guard = SETUP_SETTINGS_GUARDED[key];
    if (!guard || !guard.on(ctx.file.settings[key]) || guard.on(current[key])) return true;
    notes.push(`${SETUP_SETTINGS[key]} is on in the file but off here, so it stays off: it charges or emails clients by itself. Turn it on under ${guard.where} if you want it on this site.`);
    return false;
  });
  const steps = keys.map<Step>((key) => ({
    name: SETUP_SETTINGS[key],
    status: !(key in current) ? "add" : same(ctx.file.settings[key], current[key]) ? "same" : "change",
    write: async () => {
      // Read again as it's written, so only this setting changes.
      const fresh = await readCompany(ctx.admin, ctx.companyId);
      const settings = { ...((fresh.settings ?? {}) as Record<string, any>) };
      const value = ctx.file.settings[key];
      const guard = SETUP_SETTINGS_GUARDED[key];
      if (guard?.on(value) && !guard.on(settings[key])) throw new HttpError(409, `It was turned off here meanwhile, so it stays off. Turn it on under ${guard.where} if you want it.`);
      if (key === "branding") {
        const color = (value as { color?: unknown } | null)?.color;
        settings.branding = { ...(settings.branding ?? {}), ...(typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? { color } : {}) };
      } else if (key === "weather_rules") {
        const ids = idsOf(await readServices(ctx), (s) => s.name);
        settings.weather_rules = Array.isArray(value)
          ? value.map((rule) => {
              if (!rule || typeof rule !== "object") return rule;
              const r = rule as Record<string, unknown>;
              const id = typeof r.applies_to === "string" ? ids.get(nameKey(r.applies_to)) : undefined;
              return id ? { ...r, service_id: id } : r;
            })
          : value;
      } else {
        settings[key] = value;
      }
      done(await ctx.admin.from("companies").update({ settings: settings as never }).eq("id", ctx.companyId));
    },
  }));
  return { steps, notes };
}

async function planLogo(ctx: Ctx): Promise<AreaPlan> {
  const picture = ctx.file.logo;
  if (!picture) return { steps: [], notes: [] };
  const company = await readCompany(ctx.admin, ctx.companyId);
  const current = await ctx.book.ref((company.settings as Record<string, any> | null)?.branding?.logo ?? null);
  const p = filePicture(ctx, picture);
  if (p.type !== "png") return { steps: [bad("Logo", "The logo in the file isn't a PNG picture.")], notes: [] };
  return {
    steps: [
      {
        name: "Logo",
        status: !current ? "add" : current === picture ? "same" : "change",
        write: async () => void (await setLogo(ctx.admin, ctx.companyId, p.data)),
      },
    ],
    notes: [],
  };
}

async function planProposal(ctx: Ctx): Promise<AreaPlan> {
  if (!ctx.file.proposal) return { steps: [], notes: [] };
  const incoming = proposalSettings({ big_proposal: ctx.file.proposal });
  const company = await readCompany(ctx.admin, ctx.companyId);
  const hasOne = Boolean((company.settings as Record<string, any> | null)?.big_proposal);
  const current = await proposalItem(ctx.book, company.settings);
  return {
    steps: [
      {
        name: "Big Proposal for pressure washing and Christmas lights",
        status: !hasOne ? "add" : same(incoming, current) ? "same" : "change",
        write: async () => {
          // A picture this site's proposal already has is used again; the rest are saved as new pictures.
          const stored = new Map<string, string>();
          const path = async (picture: string | null) => {
            if (!picture) return null;
            if (!stored.has(picture)) stored.set(picture, ctx.book.pathFor(picture, "proposal") ?? (await saveProposalPicture(ctx.admin, ctx.companyId, filePicture(ctx, picture).data)));
            return stored.get(picture)!;
          };
          const brands = {} as ProposalSettings["brands"];
          for (const b of PROPOSAL_BRANDS) {
            const x = incoming.brands[b];
            const photos: string[] = [];
            for (const photo of x.photos) photos.push((await path(photo))!);
            brands[b] = { ...x, logo: await path(x.logo), testimonials_picture: await path(x.testimonials_picture), insurance_picture: await path(x.insurance_picture), photos };
          }
          await saveProposal(ctx.admin, ctx.companyId, { enabled: incoming.enabled, brands });
        },
      },
    ],
    notes: [],
  };
}

/** A price list picture saved as the price list's own upload saves one: a JPEG, in its folder, never replacing another. */
async function servicePicture(ctx: Ctx, picture: string): Promise<{ picture: string; picture_width: number; picture_height: number }> {
  const p = filePicture(ctx, picture);
  const bytes = Buffer.from(p.data, "base64");
  const size = p.type === "jpeg" ? jpegSize(bytes) : null;
  if (!size || bytes.length > PACKAGE_PICTURE_MAX_BYTES || size[0] > PACKAGE_LIMITS.picturePixels || size[1] > PACKAGE_LIMITS.picturePixels || !size[0] || !size[1]) {
    throw new HttpError(400, "Its picture isn't a JPEG the price list can use.");
  }
  const reuse = ctx.book.pathFor(picture, "services");
  if (reuse) return { picture: reuse, picture_width: size[0], picture_height: size[1] };
  const path = `${ctx.companyId}/services/${crypto.randomUUID()}.jpg`;
  const { error } = await ctx.admin.storage.from("files").upload(path, bytes, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
  if (error) throw new HttpError(502, `Couldn't save its picture: ${error.message}`);
  return { picture: path, picture_width: size[0], picture_height: size[1] };
}

async function planServices(ctx: Ctx): Promise<AreaPlan> {
  const existing = await readServices(ctx);
  const pairs = match(ctx.file.services, existing, (s) => nameKey(s.name), (e) => nameKey(e.item.name));
  return {
    steps: steps(pairs, (s) => s.name, async (s, found) => {
      const id = found?.id ?? crypto.randomUUID();
      const columns = {
        name: s.name.trim(),
        description: s.description,
        category: s.category,
        unit: s.unit,
        unit_price: s.unit_price,
        unit_cost: s.unit_cost,
        labor_cost: s.labor_cost,
        taxable: s.taxable,
        formula: s.formula,
        formula_target: s.formula_target,
        active: s.active,
        sort: s.sort,
        add_to_every_job: s.add_to_every_job,
        default_depth_in: s.default_depth_in,
      };
      const picture =
        s.picture === (found?.item.picture ?? null) && found
          ? {}
          : s.picture
            ? await servicePicture(ctx, s.picture)
            : { picture: null, picture_width: null, picture_height: null };
      if (found) done(await ctx.admin.from("services").update({ ...columns, ...picture } as never).eq("id", id).eq("company_id", ctx.companyId));
      else done(await ctx.admin.from("services").insert({ id, company_id: ctx.companyId, ...columns, ...picture } as never));
      if (!found || !same(s.materials, found.item.materials)) {
        // The new materials go in first and the old ones come out after, so a failure leaves the item's list as it was.
        const old = found ? (rows(await ctx.admin.from("service_materials").select("id").eq("service_id", id).eq("company_id", ctx.companyId)) as Array<{ id: string }>).map((m) => m.id) : [];
        if (s.materials.length) {
          done(await ctx.admin.from("service_materials").insert(s.materials.map((m, sort) => ({ id: crypto.randomUUID(), company_id: ctx.companyId, service_id: id, ...m, sort })) as never));
        }
        if (old.length) done(await ctx.admin.from("service_materials").delete().in("id", old).eq("company_id", ctx.companyId));
      }
    }),
    notes: [],
  };
}

async function planCustomFields(ctx: Ctx): Promise<AreaPlan> {
  const existing = await readCustomFields(ctx.admin, ctx.companyId);
  const key = (f: CustomFieldItem) => `${f.record_type}:${f.key}`;
  const all = match(ctx.file.custom_fields, existing, key, (e) => key(e.item));
  // A field here already of another kind keeps it: the values records hold in it are of that kind.
  const clash = all.filter((p) => p.found && p.found.item.type !== p.item.type);
  const pairs = all.filter((p) => !clash.includes(p));
  return {
    steps: [
      ...clash.map((p) => bad(p.item.label, "A field with that key is here already as a different kind, so it's left as it is: records here may hold values of its kind. Change it under Settings → Custom fields if you need to.")),
      ...steps(pairs, (f) => f.label, async (f, found) => {
        const columns = {
          label: f.label.trim(),
          // Never changed on a field that's here already (see the clash above).
          type: found?.item.type ?? f.type,
          choices: f.choices,
          show_on_pdf: f.show_on_pdf,
          show_in_portal: f.show_in_portal,
          sort: f.sort,
          archived_at: f.archived ? (found?.row.archived_at ?? new Date().toISOString()) : null,
        };
        if (found) done(await ctx.admin.from("custom_field_definitions").update(columns as never).eq("id", found.id).eq("company_id", ctx.companyId));
        else done(await ctx.admin.from("custom_field_definitions").insert({ id: crypto.randomUUID(), company_id: ctx.companyId, record_type: f.record_type, key: f.key, ...columns } as never));
      }),
    ],
    notes: [],
  };
}

async function planSections(ctx: Ctx): Promise<AreaPlan> {
  const existing = await readSections(ctx.admin, ctx.companyId);
  const pairs = match(ctx.file.contract_sections, existing, (s) => nameKey(s.title), (e) => nameKey(e.item.title));
  return {
    steps: steps(pairs, (s) => s.title, async (s, found) => {
      const columns = { title: s.title.trim(), body: s.body, place: s.place, initials: s.initials, sort: s.sort };
      if (found) done(await ctx.admin.from("contract_sections").update(columns as never).eq("id", found.id).eq("company_id", ctx.companyId));
      else done(await ctx.admin.from("contract_sections").insert({ id: crypto.randomUUID(), company_id: ctx.companyId, created_by: ctx.userId, ...columns } as never));
    }),
    notes: [],
  };
}

/** A document style's settings from the file, read with the app's own defaults, as the file holds them. */
function incomingTemplate(raw: DocumentStyleItem["settings"] | z.infer<typeof documentStyleSchema>["settings"], trade: string): PortableTemplate {
  const { letterhead_header, letterhead_footer, sections, invoice_sections, ...rest } = raw as Record<string, any>;
  const s = templateSettings({ ...rest, letterhead_header: null, letterhead_footer: null, sections: [], invoice_sections: [] }, trade);
  return { ...s, sections, invoice_sections, letterhead_header: letterhead_header ?? null, letterhead_footer: letterhead_footer ?? null };
}

async function planDocumentStyles(ctx: Ctx): Promise<AreaPlan> {
  const company = await readCompany(ctx.admin, ctx.companyId);
  const sections = await readSections(ctx.admin, ctx.companyId);
  const existing = await readDocumentStyles(ctx, company.trade_preset, namesOf(sections, (s) => s.title));
  const incoming: DocumentStyleItem[] = ctx.file.document_templates.map((t) => ({ name: t.name, is_default: t.is_default, settings: incomingTemplate(t.settings, company.trade_preset) }));
  const pairs = match(incoming, existing, (t) => nameKey(t.name), (e) => nameKey(e.item.name));
  const notes = incoming.filter((t) => t.is_default).length > 1 ? ["The file has more than one default document style: the last one is the default here."] : [];
  return {
    steps: steps(pairs, (t) => t.name, async (t, found) => {
      const ids = idsOf(await readSections(ctx.admin, ctx.companyId), (s) => s.title);
      const sectionIds = (titles: string[]) => titles.map((title) => ids.get(nameKey(title))).filter((id): id is string => Boolean(id));
      const letterhead = async (l: Letterhead | null) => {
        if (!l) return null;
        const path = ctx.book.pathFor(l.picture, "letterhead") ?? (await saveLetterheadPicture(ctx.admin, ctx.companyId, filePicture(ctx, l.picture).data)).path;
        return { path, width: l.width, height: l.height, ...(l.full_sheet ? { full_sheet: true } : {}) };
      };
      const settings = {
        ...t.settings,
        sections: sectionIds(t.settings.sections),
        invoice_sections: sectionIds(t.settings.invoice_sections),
        letterhead_header: await letterhead(t.settings.letterhead_header),
        letterhead_footer: await letterhead(t.settings.letterhead_footer),
      };
      const id = found?.id ?? crypto.randomUUID();
      // Only one style is the default: the one before it stops being it first.
      if (t.is_default) done(await ctx.admin.from("document_templates").update({ is_default: false } as never).eq("company_id", ctx.companyId).eq("is_default", true).neq("id", id));
      const columns = { name: t.name.trim(), is_default: t.is_default, settings };
      if (found) done(await ctx.admin.from("document_templates").update(columns as never).eq("id", id).eq("company_id", ctx.companyId));
      else done(await ctx.admin.from("document_templates").insert({ id, company_id: ctx.companyId, created_by: ctx.userId, ...columns } as never));
    }),
    notes,
  };
}

/**
 * What's compared for a quote template: not what the database works out itself when it's saved (a
 * line's costs from the price list, a deposit from its percent), so those never make it look changed.
 */
const quoteTemplateView = (q: QuoteTemplateItem) => ({
  ...q,
  deposit_amount: q.deposit_percent === null ? q.deposit_amount : null,
  lines: q.lines.map(({ unit_cost: _c, unit_labor_cost: _l, material_cost: _m, ...line }) => line),
  every_job_left_off: [...q.every_job_left_off].map(nameKey).sort(),
});

async function planQuoteTemplates(ctx: Ctx): Promise<AreaPlan> {
  const existing = await readQuoteTemplatesNow(ctx);
  const pairs = match(ctx.file.quote_templates, existing, (q) => nameKey(q.title), (e) => nameKey(e.item.title));
  const notes: string[] = [];
  return {
    steps: steps(
      pairs,
      (q) => q.title,
      async (q, found) => {
        const services = idsOf(await readServices(ctx), (s) => s.name);
        const sections = idsOf(await readSections(ctx.admin, ctx.companyId), (s) => s.title);
        const styles = new Map(rows(await ctx.admin.from("document_templates").select("id, name").eq("company_id", ctx.companyId)).map((t: any) => [nameKey(t.name), t.id as string]));
        const sectionIds = (titles: string[]) => titles.map((t) => sections.get(nameKey(t))).filter((id): id is string => Boolean(id));
        const id = found?.id ?? crypto.randomUUID();
        // A template is a draft with no client, no property and no number (quotes_template_check), so it can't be sent.
        const columns = {
          title: q.title.trim(),
          message: q.message,
          discount_amount: q.discount_amount,
          tax_rate: q.tax_rate,
          deposit_amount: q.deposit_amount,
          deposit_percent: q.deposit_percent,
          brand: q.brand,
          work_kind: q.work_kind,
          recurrence_rule: q.recurrence_rule,
          active_months: q.active_months,
          payment_schedule: q.payment_schedule ?? null,
          custom_fields: q.custom_fields,
          section_ids: sectionIds(q.sections),
          template_id: q.document_style ? (styles.get(nameKey(q.document_style)) ?? null) : null,
        };
        const leftOff = [...new Set(q.every_job_left_off.map((n) => services.get(nameKey(n))).filter((s): s is string => Boolean(s)))];
        if (!found) {
          done(await ctx.admin.from("quotes").insert({ id, company_id: ctx.companyId, is_template: true, status: "draft", client_id: null, property_id: null, created_by: ctx.userId, ...columns } as never));
        }
        /*
         * Its options and lines are put back as the file has them, without ever leaving it empty: the
         * options it has keep their rows (a quote has 3 at most, so new ones can't sit beside them) and
         * are rewritten only once the new lines are in; the new lines go in beside the old ones, and
         * the old lines and spare options come out last. A failure before that leaves the template as
         * it was (and a new one isn't left half made).
         */
        const oldOptions = found ? (rows(await ctx.admin.from("quote_options").select("id, name").eq("quote_id", id).eq("company_id", ctx.companyId).order("sort")) as Array<{ id: string; name: string }>) : [];
        const oldLines = found ? (rows(await ctx.admin.from("quote_line_items").select("id").eq("quote_id", id).eq("company_id", ctx.companyId)) as Array<{ id: string }>).map((l) => l.id) : [];
        const optionIds = q.options.map((_, i) => oldOptions[i]?.id ?? crypto.randomUUID());
        const optionRow = (o: QuoteTemplateItem["options"][number], sort: number) => ({ name: o.name.trim(), tier: o.tier, style: o.style || undefined, highlights: o.highlights, warranty: o.warranty, section_ids: sectionIds(o.sections), sort });
        const extraOptions = q.options.map((o, sort) => ({ o, sort })).filter(({ sort }) => !oldOptions[sort]);
        const newLines = q.lines.map(() => crypto.randomUUID());
        const undo = async () => {
          if (!found) return void (await ctx.admin.from("quotes").delete().eq("id", id).eq("company_id", ctx.companyId).eq("is_template", true));
          if (newLines.length) await ctx.admin.from("quote_line_items").delete().in("id", newLines).eq("company_id", ctx.companyId);
          if (extraOptions.length) await ctx.admin.from("quote_options").delete().in("id", extraOptions.map(({ sort }) => optionIds[sort]!)).eq("company_id", ctx.companyId);
        };
        try {
          if (extraOptions.length) {
            done(await ctx.admin.from("quote_options").insert(extraOptions.map(({ o, sort }) => ({ id: optionIds[sort], company_id: ctx.companyId, quote_id: id, ...optionRow(o, sort) })) as never));
          }
          if (q.lines.length) {
            done(
              await ctx.admin.from("quote_line_items").insert(
                q.lines.map((l, sort) => ({
                  id: newLines[sort],
                  company_id: ctx.companyId,
                  quote_id: id,
                  name: l.name,
                  description: l.description,
                  quantity: l.quantity,
                  unit: l.unit,
                  unit_price: l.unit_price,
                  unit_cost: l.unit_cost,
                  unit_labor_cost: l.unit_labor_cost,
                  material_cost: l.material_cost,
                  materials: l.materials ?? null,
                  parts: l.parts ?? null,
                  formula: l.formula,
                  taxable: l.taxable,
                  optional: l.optional,
                  selected: l.selected,
                  option_group: l.option_group,
                  option_id: l.option !== null ? (optionIds[l.option] ?? null) : null,
                  service_id: l.service ? (services.get(nameKey(l.service)) ?? null) : null,
                  sort,
                })) as never,
              ),
            );
          }
          const shown = q.shown_option !== null ? (optionIds[q.shown_option] ?? null) : null;
          if (found) done(await ctx.admin.from("quotes").update({ ...columns, option_id: shown } as never).eq("id", id).eq("company_id", ctx.companyId).eq("is_template", true));
          else if (shown) done(await ctx.admin.from("quotes").update({ option_id: shown } as never).eq("id", id).eq("company_id", ctx.companyId));
        } catch (error) {
          await undo();
          throw error;
        }
        // The options it keeps take the file's wording (a picture stays only on an option still named the same).
        for (const [sort, was] of oldOptions.entries()) {
          const o = q.options[sort];
          if (!o) continue;
          const renamed = nameKey(was.name) !== nameKey(o.name);
          done(await ctx.admin.from("quote_options").update({ ...optionRow(o, sort), ...(renamed ? { package_id: null, picture: null, picture_width: null, picture_height: null } : {}) } as never).eq("id", was.id).eq("company_id", ctx.companyId));
        }
        if (oldLines.length) done(await ctx.admin.from("quote_line_items").delete().in("id", oldLines).eq("company_id", ctx.companyId));
        const spare = oldOptions.slice(q.options.length).map((o) => o.id);
        if (spare.length) done(await ctx.admin.from("quote_options").delete().in("id", spare).eq("company_id", ctx.companyId));
        // Last: taking its old lines off made the database remember any "Add to every job" item among
        // them as left off (every_job_item_left_off), so the template's own list is set as the file has it.
        done(await ctx.admin.from("quotes").update({ every_job_items_left_off: leftOff } as never).eq("id", id).eq("company_id", ctx.companyId).eq("is_template", true));
      },
      quoteTemplateView,
    ),
    notes,
  };
}

async function readQuoteTemplatesNow(ctx: Ctx) {
  const company = await readCompany(ctx.admin, ctx.companyId);
  const services = await readServices(ctx);
  const sections = await readSections(ctx.admin, ctx.companyId);
  const sectionTitles = namesOf(sections, (s) => s.title);
  const styles = await readDocumentStyles(ctx, company.trade_preset, sectionTitles);
  return readQuoteTemplates(ctx.admin, ctx.companyId, { services: namesOf(services, (s) => s.name), sections: sectionTitles, styles: namesOf(styles, (s) => s.name) });
}

async function planChecklists(ctx: Ctx): Promise<AreaPlan> {
  const existing = await readChecklists(ctx.admin, ctx.companyId, namesOf(await readServices(ctx), (s) => s.name));
  const out: Step[] = [];
  const valid: ChecklistItem[] = [];
  for (const c of ctx.file.checklists) {
    try {
      const clean = normalizeChecklist({ name: c.name, items: c.items.map((i) => ({ ...i, options: i.options ?? null })) });
      valid.push({ ...c, name: clean.name, items: checklistItems(clean.items), services: [...c.services].sort() });
    } catch (error) {
      out.push(bad(c.name, errorWords(error)));
    }
  }
  const pairs = match(valid, existing, (c) => nameKey(c.name), (e) => nameKey(e.item.name));
  out.push(
    ...steps(pairs, (c) => c.name, async (c, found) => {
      const id = found?.id ?? crypto.randomUUID();
      const columns = { name: c.name, items: c.items, active: c.active, every_job: c.every_job, show_to_client: c.show_to_client, work: c.work };
      if (found) done(await ctx.admin.from("checklist_templates").update(columns as never).eq("id", id).eq("company_id", ctx.companyId));
      else done(await ctx.admin.from("checklist_templates").insert({ id, company_id: ctx.companyId, ...columns } as never));
      const services = idsOf(await readServices(ctx), (s) => s.name);
      const ids = [...new Set(c.services.map((n) => services.get(nameKey(n))).filter((s): s is string => Boolean(s)))];
      done(await ctx.admin.from("checklist_template_services").delete().eq("template_id", id).eq("company_id", ctx.companyId));
      if (ids.length) done(await ctx.admin.from("checklist_template_services").insert(ids.map((service_id) => ({ company_id: ctx.companyId, template_id: id, service_id })) as never));
    }),
  );
  return { steps: out, notes: [] };
}

async function planBookingForms(ctx: Ctx): Promise<AreaPlan> {
  const existing = await readBookingForms(ctx.admin, ctx.companyId, namesOf(await readServices(ctx), (s) => s.name));
  const out: Step[] = [];
  const valid: BookingFormItem[] = [];
  for (const f of ctx.file.booking_forms) {
    try {
      const clean = normalizeIntakeForm({ name: f.name, slug: f.slug, zips: f.service_area_zips, questions: f.questions.map((q) => ({ ...q, options: q.options ?? null })) });
      if (clean.slug !== f.slug) throw new Error("Its link isn't one the app would make. Download the setup file again.");
      valid.push({ ...f, name: clean.name, service_area_zips: clean.service_area_zips, questions: bookingQuestions({ name: clean.name, slug: clean.slug, service_area_zips: clean.service_area_zips, questions: clean.questions }) });
    } catch (error) {
      out.push(bad(f.name, errorWords(error)));
    }
  }
  // A form's link is its name on the site (/book/<company>/<link>), unique there.
  const pairs = match(valid, existing, (f) => f.slug, (e) => e.item.slug);
  out.push(
    ...steps(pairs, (f) => f.name, async (f, found) => {
      const services = idsOf(await readServices(ctx), (s) => s.name);
      const columns = {
        name: f.name,
        kind: f.kind,
        questions: f.questions,
        service_ids: [...new Set(f.services.map((n) => services.get(nameKey(n))).filter((s): s is string => Boolean(s)))],
        service_area_zips: f.service_area_zips,
        slot_minutes: f.slot_minutes,
        lead_time_days: f.lead_time_days,
        max_per_day: f.max_per_day,
        requires_approval: f.requires_approval,
        active: f.active,
        brand: f.brand,
        lead_source: f.lead_source,
        pick_time: f.pick_time,
      };
      // Its crew is this site's own: kept as it is, and a new form has none until one's chosen.
      if (found) done(await ctx.admin.from("intake_forms").update(columns as never).eq("id", found.id).eq("company_id", ctx.companyId));
      else done(await ctx.admin.from("intake_forms").insert({ id: crypto.randomUUID(), company_id: ctx.companyId, slug: f.slug, ...columns } as never));
    }),
  );
  return { steps: out, notes: ctx.file.booking_forms.length ? ["A form's crew isn't copied: choose it on this site."] : [] };
}

async function planWebsiteForms(ctx: Ctx): Promise<AreaPlan> {
  if (!ctx.file.website_forms.length) return { steps: [], notes: [] };
  // As Apps → Website Forms is: for those who install apps.
  if (!ctx.permissions.includes("apps")) return { steps: [], notes: ["Website forms are left as they are: your role doesn't install apps."] };
  const existing = await readWebsiteForms(ctx.admin, ctx.companyId);
  const pairs = match(ctx.file.website_forms, existing, (f) => nameKey(f.name), (e) => nameKey(e.item.name));
  const adds = pairs.some((p) => !p.found);
  const keeps = pairs.some((p) => p.found);
  return {
    // Who a form here already emails is this site's own, so it isn't compared or changed.
    steps: steps(
      pairs,
      (f) => f.name,
      async (f, found) => {
        const columns = { name: f.name.trim(), redirect_url: f.redirect_url, allowed_sites: f.allowed_sites };
        if (found) done(await ctx.admin.from("website_forms").update(columns as never).eq("id", found.id).eq("company_id", ctx.companyId));
        // A new form gets this site's own address to send to: the website's form needs pointing at it.
        else done(await ctx.admin.from("website_forms").insert({ id: crypto.randomUUID(), company_id: ctx.companyId, key: newFormKey(), kind: "contact", ...columns, email_to: f.email_to } as never));
      },
      ({ email_to: _to, ...f }) => f,
    ),
    notes: [
      ...(adds ? ["A new website form has its own address on this site: point your website's form at it (Apps → Website Forms). Check who it emails there too."] : []),
      ...(keeps ? ["A website form here already keeps the addresses it emails."] : []),
    ],
  };
}

/**
 * Sequences and rules are matched by the template they came from first (two sites made from the same
 * starters have them under the same template, however each renamed it), then by name.
 */
function matchByTemplate<T extends { name: string; template_key: string | null }>(incoming: T[], existing: Array<Existing<T>>) {
  const pool = [...existing];
  return incoming.map((item) => {
    let i = item.template_key ? pool.findIndex((e) => e.item.template_key === item.template_key) : -1;
    if (i < 0) i = pool.findIndex((e) => nameKey(e.item.name) === nameKey(item.name) && (!e.item.template_key || !item.template_key || e.item.template_key === item.template_key));
    const found = i < 0 ? undefined : pool.splice(i, 1)[0];
    return { item, found };
  });
}

async function planSequences(ctx: Ctx): Promise<AreaPlan> {
  if (!ctx.file.sequences.length) return { steps: [], notes: [] };
  if (!ctx.permissions.includes("automations")) return { steps: [], notes: ["Sequences are left as they are: your role doesn't change automations."] };
  const existing = await readSequences(ctx.admin, ctx.companyId);
  const incoming: SequenceItem[] = ctx.file.sequences.map((s) => ({ ...s, name: s.name.trim(), send_window: sendWindow(s.send_window), steps: sequenceSteps(s.steps), enabled: false }));
  const all = matchByTemplate(incoming, existing);
  // Clients partway through a sequence are on a step by its place in the list (sequence_runs.step):
  // changing its steps under them would move them to the wrong one, so it waits until they're through.
  const running = new Set(
    (rows(await ctx.admin.from("sequence_runs").select("sequence_id").eq("company_id", ctx.companyId).in("status", ["active", "paused"])) as Array<{ sequence_id: string }>).map((r) => r.sequence_id),
  );
  const busy = all.filter((p) => p.found && running.has(p.found.id) && !same(p.item.steps, p.found.item.steps));
  const pairs = all.filter((p) => !busy.includes(p));
  return {
    steps: [
      ...busy.map((p) => bad(p.item.name, "Clients are partway through it here, so its steps are left as they are. Bring the file in again once they've finished, or change it under Sequences.")),
      // On or off isn't compared: a sequence here already keeps it.
      ...steps(
        pairs,
        (s) => s.name,
        async (s, found) => {
          const columns = { name: s.name, brand: s.brand, trigger: s.trigger, on_reply: s.on_reply, send_window: s.send_window, steps: s.steps, template_key: s.template_key };
          // One that's on here stays on: turning it off would end every client's run through it for good (services/sequences.ts).
          if (found) done(await ctx.admin.from("sequences").update(columns as never).eq("id", found.id).eq("company_id", ctx.companyId));
          // A new one is off: nothing runs until someone turns it on here.
          else done(await ctx.admin.from("sequences").insert({ id: crypto.randomUUID(), company_id: ctx.companyId, created_by: ctx.userId, ...columns, enabled: false } as never));
        },
        ({ enabled: _on, ...s }) => s,
      ),
    ],
    notes: ["A sequence new to this site arrives turned off: turn on the ones you want under Sequences. One that's here already stays on or off as it is."],
  };
}

async function planRules(ctx: Ctx): Promise<AreaPlan> {
  if (!ctx.file.automations.length) return { steps: [], notes: [] };
  if (!ctx.permissions.includes("automations")) return { steps: [], notes: ["Automations are left as they are: your role doesn't change them."] };
  const existing = await readRules(ctx.admin, ctx.companyId);
  const out: Step[] = [];
  const valid: RuleItem[] = [];
  for (const r of ctx.file.automations) {
    // People are named by their ids on the other site: none of them are this site's.
    const rule: RuleItem = { ...r, name: r.name.trim(), actions: portableActions(r.actions), enabled: false };
    const needs = ruleNeeds(rule.trigger);
    if (needs && !ctx.permissions.includes(needs.permission)) {
      out.push(bad(rule.name, `It's a rule about ${needs.what}, which your role doesn't manage, so it's left as it is.`));
      continue;
    }
    const problems = validateRule({ name: rule.name, trigger: rule.trigger, delay_minutes: rule.delay_minutes, conditions: rule.conditions as Condition[], actions: rule.actions as Action[] } as Parameters<typeof validateRule>[0]);
    if (problems.length) out.push(bad(rule.name, problems[0]!));
    else valid.push(rule);
  }
  // A rule here already that this role couldn't change is never matched, so it can't be changed either.
  const pairs = matchByTemplate(valid, existing.filter((e) => mayChangeRule(e.item.trigger, ctx.permissions)));
  out.push(
    ...steps(
      pairs,
      (r) => r.name,
      async (r, found) => {
        // Who on this site's team a notice goes to is kept as it is, where it names people and the
        // action is still a notice: the file says "owners and admins" for those, which would tell more people.
        const actions = (r.actions as Array<Record<string, any>>).map((a, i) => {
          const was = (found?.row.actions as Array<Record<string, any>> | undefined)?.[i];
          if (a?.type !== "notify" || was?.type !== "notify" || !Array.isArray(was.user_ids) || !was.user_ids.length) return a;
          const { roles: _roles, ...rest } = a;
          return { ...rest, user_ids: was.user_ids, ...(Array.isArray(was.roles) && was.roles.length ? { roles: was.roles } : {}) };
        });
        const columns = { name: r.name, description: r.description, trigger: r.trigger, delay_minutes: r.delay_minutes, conditions: r.conditions, actions, template_key: r.template_key };
        // One that's on here stays on: turning it off would call off every run waiting on it (services/automations.ts).
        if (found) done(await ctx.admin.from("automation_rules").update(columns as never).eq("id", found.id).eq("company_id", ctx.companyId));
        // A new one is off: nothing runs until someone turns it on here.
        else done(await ctx.admin.from("automation_rules").insert({ id: crypto.randomUUID(), company_id: ctx.companyId, ...columns, enabled: false } as never));
      },
      ({ enabled: _on, ...r }) => r,
    ),
  );
  return {
    steps: out,
    notes: ["An automation or client notification new to this site arrives turned off: turn on the ones you want under Automations or Settings → Client notifications. One that's here already stays on or off as it is."],
  };
}

const PLANNERS: Record<SetupArea, (ctx: Ctx) => Promise<AreaPlan>> = {
  company: planCompany,
  settings: planSettings,
  logo: planLogo,
  proposal: planProposal,
  services: planServices,
  custom_fields: planCustomFields,
  contract_sections: planSections,
  document_templates: planDocumentStyles,
  quote_templates: planQuoteTemplates,
  checklists: planChecklists,
  booking_forms: planBookingForms,
  website_forms: planWebsiteForms,
  sequences: planSequences,
  automations: planRules,
};

function report(area: SetupArea, plan: AreaPlan, failed: Array<{ name: string; error: string }>): SetupAreaReport {
  const by = (s: Step["status"]) => plan.steps.filter((x) => x.status === s);
  const didFail = new Set(failed.map((f) => f.name));
  return {
    area,
    label: setupAreaLabel(area),
    added: by("add").map((s) => s.name).filter((n) => !didFail.has(n)),
    changed: by("change").map((s) => s.name).filter((n) => !didFail.has(n)),
    same: by("same").length,
    failed: [...by("bad").map((s) => ({ name: s.name, error: s.error ?? "It can't be brought in." })), ...failed],
    notes: plan.notes,
  };
}

export interface SetupTarget {
  admin: Db;
  companyId: string;
  userId: string;
  permissions: readonly string[];
}

/** What bringing `file` in would do here, area by area. Nothing is written. */
export async function previewSetup(target: SetupTarget, file: SetupFile): Promise<SetupReport> {
  const ctx: Ctx = { ...target, file, book: new PictureBook(target.admin) };
  const areas: SetupAreaReport[] = [];
  for (const { key } of SETUP_AREAS) areas.push(report(key, await PLANNERS[key](ctx), []));
  return { from: { name: file.from.name, made_at: file.made_at }, areas };
}

/**
 * Brings `file` in here, area by area in SETUP_AREAS's order (each one's names can be used by those
 * after it), each planned against the site as the areas before it left it. Returns what it did.
 */
export async function applySetup(target: SetupTarget, file: SetupFile): Promise<SetupReport> {
  const ctx: Ctx = { ...target, file, book: new PictureBook(target.admin) };
  const areas: SetupAreaReport[] = [];
  for (const { key } of SETUP_AREAS) {
    const plan = await PLANNERS[key](ctx);
    const failed: Array<{ name: string; error: string }> = [];
    for (const step of plan.steps) {
      if (step.status !== "add" && step.status !== "change") continue;
      try {
        await step.write!();
      } catch (error) {
        failed.push({ name: step.name, error: errorWords(error) });
      }
    }
    areas.push(report(key, plan, failed));
  }
  return { from: { name: file.from.name, made_at: file.made_at }, areas };
}


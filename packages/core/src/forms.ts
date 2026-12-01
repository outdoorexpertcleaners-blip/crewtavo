/**
 * Booking forms and checklists, tidied and checked the same way whether someone saves them on
 * their screens (Online booking, Settings → Checklists) or an AI assistant does (the MCP tools).
 * Problems come back as thrown errors worded for a person.
 */

// ---------------------------------------------------------------------------------------------
// Booking forms (public.intake_forms)
// ---------------------------------------------------------------------------------------------

export const INTAKE_FORM_KINDS = ["request", "assessment", "booking"] as const;
export type IntakeFormKind = (typeof INTAKE_FORM_KINDS)[number];

/**
 * Name, email, phone and address are always asked, so they aren't questions of their own.
 *
 * Three types do a job besides being answered (one of each per form, see SPECIAL_QUESTION_TYPES):
 *   heard_about   "How did you hear about us?": a dropdown; the answer becomes a new client's lead source.
 *   services      "What would you like cleaned?": tick boxes; what's ticked names the request.
 *   client_type   Residential or commercial, Residential picked to start with.
 * An option called "Other" in the first two shows a short box to say what, and the answer is saved
 * as "Other: what they typed".
 */
export const INTAKE_QUESTION_TYPES = ["text", "long_text", "number", "yes_no", "choice", "multi_choice", "files", "photos", "heard_about", "services", "client_type"] as const;
export type IntakeQuestionType = (typeof INTAKE_QUESTION_TYPES)[number];

/** The question types a form has at most one of, because each one does a job of its own. */
export const SPECIAL_QUESTION_TYPES = ["heard_about", "services", "client_type"] as const;
export type SpecialQuestionType = (typeof SPECIAL_QUESTION_TYPES)[number];
export const isSpecialQuestion = (type: string): type is SpecialQuestionType => (SPECIAL_QUESTION_TYPES as readonly string[]).includes(type);

/** The "How did you hear about us?" list a new question starts with. */
export const HEARD_ABOUT_OPTIONS = ["Google", "Facebook", "Referral from a friend", "Yard sign", "Truck", "Repeat customer", "Nextdoor", "Other"] as const;
/** The "What would you like cleaned?" list a new question starts with (the washing business's services). */
export const SERVICE_OPTIONS = ["House washing", "Roof cleaning", "Driveway & sidewalks", "Patio / pool deck", "Windows", "Gutters", "Fence / deck", "Other"] as const;
/** Residential or commercial: the first is picked to start with. */
export const CLIENT_TYPE_OPTIONS = ["Residential", "Commercial"] as const;

/** Each special question as a new one starts: its words and its list. */
export const SPECIAL_QUESTIONS: Readonly<Record<SpecialQuestionType, { key: string; label: string; required: boolean; options: readonly string[] }>> = {
  services: { key: "what_would_you_like_cleaned", label: "What would you like cleaned?", required: true, options: SERVICE_OPTIONS },
  client_type: { key: "residential_or_commercial", label: "Is this a home or a business?", required: true, options: CLIENT_TYPE_OPTIONS },
  heard_about: { key: "how_did_you_hear_about_us", label: "How did you hear about us?", required: true, options: HEARD_ABOUT_OPTIONS },
};

/** Whether an option is the "Other" one that asks them to say what. */
export const isOtherOption = (option: string) => option.trim().toLowerCase() === "other";
/** An "Other" answer as it's saved: "Other: a blog post". Just "Other" when they left the box empty. */
export const otherAnswer = (typed: string) => (typed.trim() ? `Other: ${typed.trim().replace(/\s+/g, " ").slice(0, 100)}` : "Other");

export interface IntakeQuestion {
  key: string;
  label: string;
  type: IntakeQuestionType;
  required: boolean;
  options?: string[];
}

/** A form's link: /book/<company>/<this>. */
export const formSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "form";

const hasOptions = (type: string) => type === "choice" || type === "multi_choice" || isSpecialQuestion(type);

/** A ZIP or postal code, from any country: letters, digits, spaces and dashes, up to 10 ("24141", "M5V 2T6", "SW1A 1AA"). */
export const isPostalCode = (s: string) => /^[A-Za-z0-9][A-Za-z0-9 -]{0,9}$/.test(s.trim());

const postalKey = (s: string) => s.toUpperCase().replace(/\s+/g, "");

/**
 * A booking form takes a request from its service areas, or anywhere when it has none. A postal code
 * is in an area when it starts with the area's code, ignoring case and spaces: "24141-1234" is in
 * "24141", and "M5V 2T6" in "M5V".
 */
export const inServiceArea = (postalCode: string | null | undefined, areas: readonly string[]) =>
  !areas.length || areas.some((area) => postalKey(area) && postalKey(postalCode ?? "").startsWith(postalKey(area)));

/**
 * A form ready to save: its link made from the slug or name, unique question keys, trimmed labels
 * and options, and its ZIP or postal codes in capitals. `taken` is the links the company's other forms use.
 */
export function normalizeIntakeForm(
  form: { name: string; slug?: string | null; zips: readonly string[]; questions: ReadonlyArray<{ key?: string | null; label: string; type: string; required?: boolean; options?: readonly string[] | null }> },
  taken: readonly string[] = [],
): { name: string; slug: string; service_area_zips: string[]; questions: IntakeQuestion[] } {
  const name = form.name.trim();
  if (!name) throw new Error("Name the form.");
  const slug = form.slug?.trim() ? formSlug(form.slug) : formSlug(name);
  if (taken.includes(slug)) throw new Error("Another form already uses that link.");
  const zips = form.zips.map((z) => z.trim().toUpperCase()).filter(Boolean);
  const badZips = zips.filter((z) => !isPostalCode(z));
  if (badZips.length) throw new Error(`Not a ZIP or postal code: ${badZips.slice(0, 3).join(", ")}`);
  const questions = form.questions.filter((q) => q.type !== "address");
  if (questions.length > 30) throw new Error("A form can have at most 30 questions.");
  if (questions.some((q) => !(INTAKE_QUESTION_TYPES as readonly string[]).includes(q.type))) throw new Error(`Question types are: ${INTAKE_QUESTION_TYPES.join(", ")}.`);
  if (questions.some((q) => !q.label.trim())) throw new Error("Every question needs a label.");
  if (questions.some((q) => hasOptions(q.type) && !q.options?.some((o) => o.trim()))) throw new Error("Choice questions need options.");
  for (const type of SPECIAL_QUESTION_TYPES) {
    if (questions.filter((q) => q.type === type).length > 1) throw new Error(`A form can ask "${SPECIAL_QUESTIONS[type].label}" only once.`);
  }
  if (questions.some((q) => q.type === "client_type" && q.options!.filter((o) => o.trim()).length < 2)) throw new Error("The residential or commercial question needs two choices.");
  const keys = new Set<string>();
  const clean = questions.map((q) => {
    let key = q.key || formSlug(q.label).replace(/-/g, "_");
    while (keys.has(key)) key = `${key}_2`;
    keys.add(key);
    return {
      key,
      label: q.label.trim(),
      type: q.type as IntakeQuestionType,
      required: q.required === true,
      options: hasOptions(q.type) ? q.options?.map((o) => o.trim()).filter(Boolean) : undefined,
    };
  });
  return { name, slug, service_area_zips: [...new Set(zips)], questions: clean };
}

// ---------------------------------------------------------------------------------------------
// What a sent booking form's special questions and its website say (routes/public.ts)
// ---------------------------------------------------------------------------------------------

export interface FormExtras {
  /** "How did you hear about us?": a new client's lead source ("Google", "Other: a blog post"). */
  heardAbout: string | null;
  /** What they ticked under "What would you like cleaned?", in the form's order. */
  services: string[];
  /** Residential or Commercial (or the form's own words for them). */
  clientType: string | null;
}

/** An answer to a list question, if it's one of the list (or "Other: …" where the list has Other). */
function listAnswer(value: unknown, options: readonly string[]): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const plain = options.find((o) => o.trim().toLowerCase() === text.toLowerCase());
  if (plain) return plain.trim();
  if (options.some(isOtherOption) && /^other\s*:/i.test(text)) return otherAnswer(text.replace(/^other\s*:/i, ""));
  return null;
}

/**
 * What a form's special questions were answered with. Anything that isn't one of the question's
 * own choices is left out, so a made-up answer can't become a lead source.
 */
export function formExtras(questions: unknown, answers: Record<string, unknown>): FormExtras {
  const list = (Array.isArray(questions) ? questions : []) as Array<Partial<IntakeQuestion>>;
  const find = (type: SpecialQuestionType) => list.find((q) => q.type === type && typeof q.key === "string");
  const heard = find("heard_about");
  const services = find("services");
  const kind = find("client_type");
  const ticked = services && Array.isArray(answers[services.key!]) ? (answers[services.key!] as unknown[]) : [];
  return {
    heardAbout: heard ? listAnswer(answers[heard.key!], heard.options ?? []) : null,
    services: services ? [...new Set(ticked.map((v) => listAnswer(v, services.options ?? [])).filter((v): v is string => Boolean(v)))] : [],
    clientType: kind ? listAnswer(answers[kind.key!], kind.options ?? []) : null,
  };
}

/** The special questions a form asks that are required and weren't answered (by their labels). */
export function missingExtras(questions: unknown, answers: Record<string, unknown>): string[] {
  const list = (Array.isArray(questions) ? questions : []) as Array<Partial<IntakeQuestion>>;
  const got = formExtras(list, answers);
  return list
    .filter((q) => q.required && q.type && isSpecialQuestion(q.type))
    .filter((q) => (q.type === "heard_about" ? !got.heardAbout : q.type === "services" ? !got.services.length : !got.clientType))
    .map((q) => q.label ?? "");
}

/**
 * The request's title from what they ticked: "House washing, Roof cleaning", with "Commercial: " in
 * front for a business, so the office and its notice see the work at a glance. The form's name when
 * nothing was ticked.
 */
export function formRequestTitle(formName: string, extras: Pick<FormExtras, "services" | "clientType">): string {
  if (!extras.services.length) return formName;
  const commercial = extras.clientType && /commercial|business/i.test(extras.clientType) ? "Commercial: " : "";
  const title = `${commercial}${extras.services.join(", ")}`;
  return title.length > 200 ? `${title.slice(0, 197)}...` : title;
}

/** Where a website visitor came from, as the embedded form passes it on (embed.ts). */
export interface FormTracking {
  /** The website page the form was on, without its ?query. */
  page?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  /** A Google Ads click. */
  gclid?: string;
  /** A Facebook or Instagram ad click. */
  fbclid?: string;
}
export const TRACKING_KEYS = ["utm_source", "utm_medium", "utm_campaign", "gclid", "fbclid"] as const;

/** Printable text only, spaces tidied, cut to `max`; null when nothing is left. */
const cleanText = (value: unknown, max: number) => {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

/**
 * The tracking a form was sent with, tidied: the page as an http(s) address with no ?query or
 * #part (so nothing personal a page's address might hold is kept), the campaign words and click ids
 * as short text. Anything else is dropped.
 */
export function cleanTracking(raw: unknown): FormTracking {
  const given = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: FormTracking = {};
  const page = cleanText(given.page, 500);
  const m = page ? /^(https?:\/\/[^\s?#]+)/i.exec(page) : null;
  if (m) out.page = m[1]!.slice(0, 300);
  for (const key of TRACKING_KEYS) {
    const value = cleanText(given[key], key === "gclid" || key === "fbclid" ? 200 : 100);
    if (value) out[key] = value;
  }
  return out;
}

/** The request's details lines for where it came from, as the office reads them. Empty when nothing's known. */
export function trackingLines(tracking: FormTracking): string[] {
  const lines: string[] = [];
  if (tracking.page) lines.push(`Sent from this page: ${tracking.page}`);
  const campaign = [
    tracking.utm_source && `source ${tracking.utm_source}`,
    tracking.utm_medium && `medium ${tracking.utm_medium}`,
    tracking.utm_campaign && `campaign ${tracking.utm_campaign}`,
  ].filter(Boolean);
  if (campaign.length) lines.push(`Ad or campaign link: ${campaign.join(", ")}`);
  if (tracking.gclid) lines.push(`Came from a Google Ads click (gclid ${tracking.gclid})`);
  if (tracking.fbclid) lines.push(`Came from a Facebook or Instagram link (fbclid ${tracking.fbclid})`);
  return lines;
}

// ---------------------------------------------------------------------------------------------
// How a form looks on the business's website (intake_forms.look)
// ---------------------------------------------------------------------------------------------

/** The fonts a form can be shown in, from Google Fonts (loaded on the form's page only when picked). */
export const FORM_FONTS = ["Jost", "Montserrat", "Poppins", "Open Sans", "Roboto", "Lato", "Inter", "Nunito"] as const;
export type FormFont = (typeof FORM_FONTS)[number];

export interface FormLook {
  /** The buttons' and picked choices' color, like "#005DC8"; null keeps the app's own. */
  accent: string | null;
  /** null keeps the app's own font. */
  font: FormFont | null;
  /** A short line under the form's name: "We'll get back to you within 24 hours." */
  header: string | null;
}

export const FORM_HEADER_MAX = 140;

/** A form's look as saved, with anything that isn't a color, one of the fonts or a short line dropped. */
export function formLook(raw: unknown): FormLook {
  const given = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const accent = typeof given.accent === "string" && /^#[0-9a-f]{6}$/i.test(given.accent.trim()) ? given.accent.trim().toUpperCase() : null;
  const font = (FORM_FONTS as readonly string[]).find((f) => f === given.font) as FormFont | undefined;
  return { accent, font: font ?? null, header: cleanText(given.header, FORM_HEADER_MAX) };
}

/** A font with the device's own behind it, for while it loads or if Google Fonts can't be reached. */
export const formFontStack = (font: FormFont) => `"${font}", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;

/** The Google Fonts stylesheet for a form's font. */
export const formFontUrl = (font: FormFont) => `https://fonts.googleapis.com/css2?family=${font.replace(/ /g, "+")}:wght@400;500;600;700;800&display=swap`;

// ---------------------------------------------------------------------------------------------
// Checklists (public.checklist_templates)
// ---------------------------------------------------------------------------------------------

export const CHECKLIST_ITEM_TYPES = ["check", "number", "text", "choice", "photo", "signature"] as const;
export type ChecklistItemType = (typeof CHECKLIST_ITEM_TYPES)[number];

export interface ChecklistItem {
  key: string;
  label: string;
  type: ChecklistItemType;
  required: boolean;
  options?: string[];
  /** A guide the item links to. */
  sop_page_id?: string;
}

export const MAX_CHECKLIST_ITEMS = 60;

/** A key for an item, from its label, that none of `taken` uses. */
export function checklistItemKey(label: string, taken: readonly string[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "item";
  let key = base;
  for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`;
  return key;
}

/** A checklist ready to save: a name, and items with unique keys and trimmed labels and options. */
export function normalizeChecklist(checklist: {
  name: string;
  items: ReadonlyArray<{ key?: string | null; label: string; type: string; required?: boolean; options?: readonly string[] | null; sop_page_id?: string | null }>;
}): { name: string; items: ChecklistItem[] } {
  const name = checklist.name.trim();
  if (!name) throw new Error("Name the checklist.");
  if (!checklist.items.length) throw new Error("Add at least one item.");
  if (checklist.items.length > MAX_CHECKLIST_ITEMS) throw new Error(`A checklist can have at most ${MAX_CHECKLIST_ITEMS} items.`);
  if (checklist.items.some((i) => !(CHECKLIST_ITEM_TYPES as readonly string[]).includes(i.type))) throw new Error(`Item types are: ${CHECKLIST_ITEM_TYPES.join(", ")}.`);
  if (checklist.items.some((i) => !i.label.trim())) throw new Error("Every item needs a label.");
  if (checklist.items.some((i) => i.type === "choice" && !i.options?.some((o) => o.trim()))) throw new Error("Choice items need at least one option.");
  const taken: string[] = [];
  const items = checklist.items.map((i) => {
    const key = i.key && !taken.includes(i.key) ? i.key : checklistItemKey(i.label, taken);
    taken.push(key);
    return {
      key,
      label: i.label.trim(),
      type: i.type as ChecklistItemType,
      required: i.required === true,
      options: i.type === "choice" ? i.options?.map((o) => o.trim()).filter(Boolean) : undefined,
      ...(i.sop_page_id ? { sop_page_id: i.sop_page_id } : {}),
    };
  });
  return { name, items };
}

// ---------------------------------------------------------------------------------------------
// Filled-in checklists (public.checklist_responses)
// ---------------------------------------------------------------------------------------------

/**
 * One item of a filled-in checklist, as it reads. `text` is null when it isn't answered; a check is
 * "Yes" or "No". A signature reads as the printed name, with its drawing (`image`, a PNG data URL).
 * A photo item has no answer of its own: the field app adds its photos to the visit's. `missing` is
 * a required item the field app still asks for.
 */
export interface ChecklistAnswer {
  key: string;
  label: string;
  type: ChecklistItemType;
  text: string | null;
  image?: string;
  missing: boolean;
}

function answerText(type: ChecklistItemType, value: unknown): { text: string | null; image?: string } {
  if (type === "photo") return { text: null };
  if (type === "check") return { text: value === true ? "Yes" : "No" };
  // Older checklists stored a typed name; a drawn one is { name, image }, and only counts with the drawing.
  if (type === "signature" && value && typeof value === "object") {
    const { name, image } = value as { name?: unknown; image?: unknown };
    return typeof image === "string" && image ? { text: (typeof name === "string" && name.trim()) || "Signed", image } : { text: null };
  }
  const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return { text: text || null };
}

/**
 * A filled-in checklist's answers in its items' order, the same words wherever they show (a job,
 * a visit, the Client Hub, the invoice, the assistant, the data download). `items` is the checklist's
 * (checklist_templates.items); with the checklist deleted (null), each answer shows under its key.
 */
export function checklistAnswers(items: unknown, answers: unknown): ChecklistAnswer[] {
  const given = (answers && typeof answers === "object" && !Array.isArray(answers) ? answers : {}) as Record<string, unknown>;
  const list: ReadonlyArray<Pick<ChecklistItem, "key" | "label" | "type" | "required">> = Array.isArray(items)
    ? (items as ChecklistItem[])
    : Object.entries(given).map(([key, v]) => ({ key, label: key.replace(/_/g, " "), type: (typeof v === "boolean" ? "check" : v && typeof v === "object" ? "signature" : "text") as ChecklistItemType, required: false }));
  return list.map((item) => {
    const value = given[item.key];
    const read = answerText(item.type, value);
    const answered = item.type === "check" ? value === true : read.text !== null;
    return { key: item.key, label: item.label, type: item.type, ...read, missing: item.required && item.type !== "photo" && !answered };
  });
}

/** A filled-in checklist as its client sees it (Show to client on), on a past visit and the invoice. */
export interface ClientChecklist {
  name: string;
  /** The visit's day. */
  visit_on: string | null;
  answers: Array<{ label: string; text: string }>;
}

/**
 * What a client is shown of a checklist's answers: the answered items in words. Never photos (they
 * are the visit's, not the item's), drawings, or answers to items the checklist no longer has.
 */
export const clientAnswers = (items: unknown, answers: unknown): ClientChecklist["answers"] =>
  checklistAnswers(Array.isArray(items) ? items : [], answers).flatMap((a) => (a.text !== null && a.type !== "photo" ? [{ label: a.label, text: a.text }] : []));

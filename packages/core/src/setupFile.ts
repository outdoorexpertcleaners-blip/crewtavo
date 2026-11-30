/**
 * The setup file (Settings → Your data → Download setup file / Bring in setup file): everything a
 * business sets up once, as one JSON file, so the owner can copy the test site's setup to the live
 * site without anyone typing a password or a key into either.
 *
 * What it holds is what a business configures that is neither its customers' records nor a secret:
 * the company's details, the settings below (SETUP_SETTINGS), the logo, the Big Proposal for
 * both brands, the price list, custom fields, contract sections, document styles, quote templates,
 * checklists, booking and website forms, sequences and automation rules. Pictures travel inside the
 * file as base64, each named by its SHA-256, so the same picture is in it once and bringing the file
 * in twice doesn't make copies.
 *
 * Bringing it in (apps/api/src/services/setupFile.ts) matches each thing by its name, so a second
 * time updates in place instead of adding twice, and never touches what isn't in the file:
 * connections and their keys, Settings → Sending, the team, customers and their records, and the
 * next numbers. A sequence or automation rule that's new to the site arrives turned off, and one the
 * site already has stays as on or off as it was. A setting that charges clients or sends to them by
 * itself (SETUP_SETTINGS_GUARDED) is never switched on by a file.
 *
 * This file is the format alone, shared by the server and the web app: its version, its areas in
 * the order they're brought in, which settings travel, and what a preview and a summary look like.
 */

/** What a setup file says it is, so a different JSON file is turned away in plain words. */
export const SETUP_FILE_FORMAT = "business-setup";

/**
 * The file's version. A newer app may read older versions; a file from a newer app than this one
 * is turned away (it may hold things this one would drop without saying).
 */
export const SETUP_FILE_VERSION = 1;

/**
 * The most a setup file may be, pictures and all. The Big Proposal alone can hold 27 pictures per
 * brand that the browser has already made smaller (usually 200–500 KB each), and base64 adds a
 * third, so a full setup is typically 10–30 MB.
 */
export const SETUP_FILE_MAX_BYTES = 40 * 1024 * 1024;

/** The areas of a setup, in the order they're brought in: each one's names may be used by those after it. */
export const SETUP_AREAS = [
  { key: "company", label: "Company details" },
  // Before settings: a weather rule names its price list item.
  { key: "services", label: "Price list" },
  { key: "settings", label: "Settings" },
  { key: "logo", label: "Logo" },
  { key: "proposal", label: "Big Proposal" },
  { key: "custom_fields", label: "Custom fields" },
  { key: "contract_sections", label: "Contract sections" },
  { key: "document_templates", label: "Document styles" },
  { key: "quote_templates", label: "Quote templates" },
  { key: "checklists", label: "Checklists" },
  { key: "booking_forms", label: "Online booking forms" },
  { key: "website_forms", label: "Website forms" },
  { key: "sequences", label: "Sequences" },
  { key: "automations", label: "Automations and client notifications" },
] as const;

export type SetupArea = (typeof SETUP_AREAS)[number]["key"];

export const setupAreaLabel = (area: SetupArea) => SETUP_AREAS.find((a) => a.key === area)!.label;

/**
 * The companies.settings keys a setup file carries, with what people call them: an allow-list, so a key added to settings later
 * stays out until someone decides it belongs here. Each is something the business chose on a
 * settings screen, holds no secret and names no person or record.
 */
export const SETUP_SETTINGS = {
  // Settings → Company
  payment_terms_days: "Payment terms",
  default_tax_rate: "Sales tax",
  quote_valid_days: "Days a quote is good for",
  working_hours: "Working hours and workdays",
  arrival_window_min: "Arrival window",
  // Only its color travels; the logo is its own area (the stored picture's path is this site's).
  branding: "Brand color",
  clock: "Time clock (breaks, location, the clock at the property)",
  jobs: "Jobs finish when their visits are done",
  minimum_charge: "Minimum charge",
  late_fee: "Late fee",
  privacy_url: "Privacy policy link",
  // Where routes start: worked out from the company's address, which travels too.
  depot: "Where routes start",
  // Settings → Company → Quotes and payments: whether a scheduled payment's invoice goes to the client by itself.
  payment_schedule: "Send scheduled payments to clients by themselves",
  quotes: "Quote alerts and drafts",
  profit_alert_percent: "Profit alert",
  // Settings → Schedule and routes
  schedule: "Schedule and routes",
  // Settings → Weather rules (a rule's price list item is matched by name on the other site)
  weather_rules: "Weather rules",
  // The trade's formulas and the paving and roofing set-ups
  formulas: "Formulas",
  paving_calculator: "Paving calculator",
  roofing: "Roofing price ranges",
  // Finance targets
  revenue_goal: "Revenue goal",
  margin_target: "Margin target",
  // Review links and wording (Marketing → Reviews, Sequences → review links)
  review_url: "Google review link (pressure washing)",
  review_url_lights: "Google review link (Christmas lights)",
  review_message: "Review request wording",
  reviews: "Review reminders",
  quote_reviews: "Reviews shown on quotes",
  // The number the office's alerts are texted to (Sequences)
  sequence_alert_phone: "Office alert number",
  // Website forms switched on (the forms themselves are their own area)
  website_forms: "Website forms switched on",
} as const;

export type SetupSettingsKey = keyof typeof SETUP_SETTINGS;
export const SETUP_SETTINGS_KEYS = Object.keys(SETUP_SETTINGS) as SetupSettingsKey[];

/**
 * Settings that charge clients or send to them by themselves once they're on: a late fee goes on
 * every overdue invoice on the site within the hour (add_late_fees), and a scheduled payment's
 * invoice is emailed to the client (services/installments.ts). A file may change one that's on here
 * already, or turn one off, but never turn one on: the owner does that on this site, on the
 * setting's own screen. `on` reads the value as the code that acts on it does.
 */
export const SETUP_SETTINGS_GUARDED: Partial<Record<SetupSettingsKey, { where: string; on: (value: unknown) => boolean }>> = {
  late_fee: {
    where: "Settings → Company",
    // As add_late_fees reads it (any amount at all), which counts more as on than core billing's lateFeeSettings.
    on: (v) => {
      const fee = v as { type?: unknown; amount?: unknown } | null;
      return Boolean(fee && typeof fee === "object" && (fee.type === "flat" || fee.type === "percent") && typeof fee.amount === "number");
    },
  },
  payment_schedule: {
    where: "Settings → Company → Quotes and payments",
    on: (v) => Boolean(v && typeof v === "object" && (v as { send?: unknown }).send === true),
  },
};

/**
 * Settings that never travel, and why: written down so a test can hold the line, and so whoever
 * adds a key to the list above sees these were left out on purpose.
 */
export const SETUP_SETTINGS_NEVER: Record<string, string> = {
  sending: "Settings → Sending: the safety lock, test lists and each brand's mode stay with each site.",
  autopay: "Payments: set up with the site's own Stripe or Square connection.",
  card_required: "Payments: set up with the site's own Stripe or Square connection.",
  jobs_default: "Payments: set up with the site's own Stripe or Square connection.",
  hub_tips: "Payments: set up with the site's own Stripe or Square connection.",
  maps: "Holds a map key.",
  ai: "AI connections and their keys.",
  quote_ai: "AI connections and their keys.",
  receipt_reading: "AI connections and their keys.",
  assistants: "AI assistant access is decided on each site.",
  marketing: "Marketing's senders and connections.",
  social: "Facebook and Instagram connections.",
  storage: "Each site's own storage.",
  railway_setup: "Each site's own hosting.",
  railway_later: "Each site's own hosting.",
  hosting_alerts: "Each site's own hosting.",
  website: "The website connection.",
  website_analytics: "The website connection.",
  drive: "Google Drive connection.",
  team_chat: "The team's own.",
  subs: "The team's own.",
  terms: "Each site's own agreement to the terms.",
  big_proposal: "Travels as its own area, with its pictures.",
  visit_notices: "A question each site answers for itself.",
  contact_messages: "Whether a client's other contacts get their messages is a yes each site's owner gives (the Clients page asks).",
};

/** The fields of companies that travel. The name is only set where the other site has none. */
export const SETUP_COMPANY_FIELDS = ["name", "phone", "email", "website", "address", "timezone", "currency"] as const;

/** What bringing in one area would do (the preview) or did (the summary). Names are as people see them. */
export interface SetupAreaReport {
  area: SetupArea;
  label: string;
  /** Not on this site yet: added. */
  added: string[];
  /** On this site already, and different: updated in place. */
  changed: string[];
  /** How many are on this site already, just the same. */
  same: number;
  /** Can't be brought in, and why (a hand-edited file's mistake, or what the database turned down). */
  failed: Array<{ name: string; error: string }>;
  /** Anything else to know, in plain words ("Arrives turned off."). */
  notes: string[];
}

export interface SetupReport {
  /** The business the file came from, and when it was made. */
  from: { name: string; made_at: string };
  areas: SetupAreaReport[];
}

/** Nothing to add or change anywhere: bringing the file in again would do nothing. */
export const setupUnchanged = (report: SetupReport) => report.areas.every((a) => !a.added.length && !a.changed.length);

/** "3 added, 2 updated, 5 already the same", for one area. */
export function setupAreaLine(a: Pick<SetupAreaReport, "added" | "changed" | "same" | "failed">): string {
  const parts = [
    a.added.length && `${a.added.length} added`,
    a.changed.length && `${a.changed.length} updated`,
    a.same && `${a.same} already the same`,
    a.failed.length && `${a.failed.length} couldn't be brought in`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Nothing in the file";
}

/** The file's name when it's downloaded: the business and the day, so a few sit side by side. */
export function setupFileName(companyName: string, day: string): string {
  const slug = companyName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "business";
  return `${slug}-setup-${day}.json`;
}

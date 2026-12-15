import { msg } from "./i18n";

/**
 * Kinds of notification a person can also get by email, text or a push to their phone (the bell in
 * the app always shows everything). Mirrors the check on public.notification_prefs. The words are
 * shown with t() (Settings → Profile can be in Spanish).
 */
export const NOTIFICATION_TOPICS = [
  { key: "schedule", label: msg("My schedule changes"), hint: msg("Added to or taken off a visit, moved or cancelled") },
  { key: "client", label: msg("Messages from clients"), hint: msg("Texts and Client Hub messages") },
  { key: "time", label: msg("Clock reminders"), hint: msg("When a clock has been running too long") },
  { key: "equipment", label: msg("Equipment maintenance"), hint: msg("Service coming due or overdue, tags and inspection stickers running out") },
  // People with the subs area only (packages/core/src/roles.ts).
  { key: "subs", label: msg("Subcontractors"), hint: msg("Insurance running out, paperwork a sub sends in, and answers to job offers") },
  // Owners, admins and office staff with the marketing area, while Google Business Profile brings
  // reviews in (apps/api/src/services/googleReviews.ts). By email only 1 and 2 stars (byEmail).
  // Owners and admins who connect apps hear when it needs them (reviewNoticesFor).
  { key: "reviews", label: msg("Google reviews"), hint: msg("New reviews, low ratings first. Email only for 1 and 2 stars") },
  // The same people, while Marketing → Social posts (apps/api/src/services/social.ts): an automatic
  // post scheduled (push only, byEmail), and a post that didn't all go or may have gone.
  { key: "social", label: msg("Social posts"), hint: msg("Automatic posts coming up, and posts that didn't go. Email only for those that didn't") },
  // Subs only: their job offers and their pay (on by default, texts too: an offer waits for their answer).
  { key: "jobs", label: msg("My jobs"), hint: msg("Job offers, and what you're owed and paid") },
  // The office's own automations when a client says yes, asks for changes or pays (SALES_NOTICES):
  // the news an owner wants on their phone right away, so owners get it by text and email too
  // (defaultNotificationPrefs). Everyone else the rules notify gets it by email and push.
  { key: "sales", label: msg("Approved quotes and payments"), hint: msg("A client approves a quote or asks for changes, or pays an invoice") },
  { key: "alerts", label: msg("Other alerts"), hint: msg("Leads handed to you, and your company's other automations, like a new online request") },
  { key: "chat", label: msg("Team chat"), hint: msg("When someone @mentions you or your role") },
  // Owners and admins: Railway's warnings (services/hosting.ts) and storage nearing its limit
  // (services/storageUsage.ts), and owners: the nightly database backup failing (services/backups.ts).
  // Off Railway, Settings → Profile calls it "Storage and backups".
  { key: "hosting", label: msg("Railway"), hint: msg("Before the trial runs out, or when the bill goes over the plan, storage fills up or the nightly backup stops working") },
] as const;
export type NotificationTopic = (typeof NOTIFICATION_TOPICS)[number]["key"];

export const NOTIFICATION_CHANNELS = ["email", "sms", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** Defaults until a person changes them (same as the column defaults). */
export const DEFAULT_NOTIFICATION_PREFS: Record<NotificationChannel, NotificationTopic[]> = {
  email: ["schedule", "jobs", "hosting", "reviews", "social", "sales"],
  sms: ["jobs"],
  push: ["schedule", "client", "equipment", "subs", "jobs", "time", "alerts", "chat", "hosting", "reviews", "social", "sales"],
};

/**
 * A person's defaults until they change them: owners also get approved quotes and payments by text
 * (they're who wants to know the moment a client says yes or pays). The database's column defaults
 * are DEFAULT_NOTIFICATION_PREFS; an owner's row, when they have one, was given texts for it by
 * 202612140006301_owner_sales_alerts.sql.
 */
export function defaultNotificationPrefs(role: string | null | undefined): Record<NotificationChannel, NotificationTopic[]> {
  if (role !== "owner") return DEFAULT_NOTIFICATION_PREFS;
  return { ...DEFAULT_NOTIFICATION_PREFS, sms: [...DEFAULT_NOTIFICATION_PREFS.sms, "sales"] };
}

/**
 * The automation triggers whose "Notify" action makes a notification of its own kind, under
 * "Approved quotes and payments" (topic sales). Every other rule's notification takes its subject's
 * type (quote, invoice...) as its kind, as before, and comes under "Other alerts".
 */
export const SALES_NOTICES: Readonly<Record<string, string>> = {
  "quote.approved": "quote_approved",
  "quote.changes_requested": "quote_changes",
  "invoice.paid": "invoice_paid",
  "payment.received": "payment_received",
};

/** The kind an automation's notification is saved with: its own for SALES_NOTICES, else the subject's type. */
export const automationNoticeKind = (trigger: string | null | undefined, subject: string) => (trigger && SALES_NOTICES[trigger]) || subject;

/**
 * notifications.kind -> topic. Automations use the subject's type (quote, invoice...) as the kind,
 * except the SALES_NOTICES ones.
 */
export function notificationTopic(kind: string): NotificationTopic {
  if (Object.values(SALES_NOTICES).includes(kind)) return "sales";
  // Snow tomorrow (Apps → Crewtavo - Snow) is schedule news: the crew may be going out.
  if (kind === "snow") return "schedule";
  if (kind === "schedule" || kind === "client" || kind === "equipment" || kind === "time" || kind === "chat" || kind === "hosting" || kind === "subs" || kind === "jobs") return kind;
  // A new review, one of 1 or 2 stars (or changed down to that), and Google access starting or stopping.
  if (kind === "review" || kind === "review_low" || kind === "review_access") return "reviews";
  // An automatic post scheduled, and a post that didn't all go or Facebook & Instagram needing a sign-in.
  if (kind === "social_scheduled" || kind === "social_failed") return "social";
  return "alerts";
}

/**
 * What the Google reviews topic brings someone, so it's offered to everyone it reaches: "reviews"
 * (new reviews and Google's first sync, for owners, admins and office staff with the marketing
 * area, as private.marketing_office picks them), "access" (Google Business Profile needing a
 * sign-in or a location picked, for owners and admins with the apps area but not marketing, as
 * private.apps_admins picks them), or null. Nothing goes while Marketing is uninstalled.
 */
export function reviewNoticesFor(who: { role: string; permissions: readonly string[] }, marketingInstalled: boolean): "reviews" | "access" | null {
  if (!marketingInstalled) return null;
  const has = (area: string) => who.role === "owner" || who.permissions.includes(area);
  if ((who.role === "owner" || who.role === "admin" || who.role === "office") && has("marketing")) return "reviews";
  if (who.role === "admin" && has("apps")) return "access";
  return null;
}

/** The topic's words for someone who hears only when Google Business Profile needs them. */
export const REVIEW_ACCESS_HINT = msg("When Google Business Profile needs signing in again or a location picked");
/** The Social posts topic's hint for those same owners and admins: they hear only about Facebook & Instagram's sign-in. */
export const SOCIAL_ACCESS_HINT = msg("When Facebook & Instagram needs signing in again");

/**
 * The kinds that tell owners and admins the company's email or texts have stopped going out
 * (public.note_sending). They come under "Other alerts", and never by the channel they're about.
 */
export const SENDING_WARNINGS = { email: "email_failing", sms: "texts_failing" } as const;

/**
 * Whether a kind goes by email for someone who has its topic on. A review of 3 stars or more is
 * only for the bell and the phone: an email is for the ones to answer first (review_low). An
 * automatic post scheduled is the same: only one that didn't go is worth an email. And a warning
 * that email isn't going out can't come by email.
 */
export const byEmail = (kind: string) => kind !== "review" && kind !== "social_scheduled" && kind !== SENDING_WARNINGS.email;

/** Whether a kind goes by text: all but the warning that texts aren't going out. */
export const byText = (kind: string) => kind !== SENDING_WARNINGS.sms;

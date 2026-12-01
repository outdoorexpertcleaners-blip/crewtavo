/**
 * Settings → Sales goals and Settings → Ad spend, the parts with no screen in them (tested in
 * apps/web/test/homeGlance.test.ts). The goals and spend are kept in sales_goals and marketing_spend
 * (supabase/migrations/202612010005001_sales_goals_and_ad_spend.sql) and read by the home page.
 */
import { addMonths } from "@crewtavo/core/homeDashboard";

/** The months the goals grid shows: every month of this year and next, as their first days. */
export function goalMonths(today: string): string[] {
  const start = `${today.slice(0, 4)}-01-01`;
  return Array.from({ length: 24 }, (_, i) => addMonths(start, i));
}

/** "Jan", or "January 2027" with `long`. */
export const monthLabel = (month: string, long = false) =>
  new Date(`${month}T12:00:00Z`).toLocaleDateString("en-US", long ? { month: "long", year: "numeric", timeZone: "UTC" } : { month: "short", timeZone: "UTC" });

/** The sources every month offers, before any of the business's own. */
export const SPEND_SOURCES = ["Facebook Ads", "Yard signs", "Google", "Other"] as const;

/**
 * The rows the ad spend page shows for a month and brand: the usual sources, then each source
 * already saved for it, then the lead sources on the business's clients (so "Nextdoor" spend lines
 * up with the clients who came from Nextdoor), each once whatever its capitals.
 */
export function spendSources(saved: readonly string[], leadSources: readonly string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of [...SPEND_SOURCES, ...saved, ...leadSources]) {
    const clean = name.trim().replace(/\s+/g, " ");
    const key = clean.toLowerCase();
    if (!clean || clean.length > 60 || seen.has(key) || key === "before tracking") continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/** "2026-12" from an <input type="month"> into the month's first day, or null when it isn't one. */
export const monthFromInput = (value: string): string | null => (/^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? `${value}-01` : null);

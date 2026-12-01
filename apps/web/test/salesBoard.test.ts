/**
 * The sales board's date range, old-quotes summary and sideways scrolling, and the quotes list's
 * date filter (features/pipeline, features/quotes/QuotesPage.tsx). The date logic itself is core
 * salesDates.ts's (packages/core/test/salesDates.test.ts).
 */
import { listRange } from "@crewtavo/core/salesDates";
import { describe, expect, it } from "vitest";
import { wheelSideways } from "../src/features/pipeline/boardScroll";
import { agoText, approvedSince, cardLink, closedSince, isImportedQuote, olderLabel, shortDay } from "../src/features/pipeline/PipelinePage";
import { quoteDateFilter } from "../src/features/quotes/QuotesPage";

const NY = "America/New_York";
const days90 = listRange("90d", "2026-11-30", NY);
const all = listRange("all", "2026-11-30", NY);

describe("the sales board", () => {
  it("dates a card as Nov 3, with the year once it isn't this one", () => {
    expect(shortDay("2026-11-03T16:00:00.000Z", NY, "2026-11-30")).toBe("Nov 3");
    // 11 pm Nov 2 in New York, though Nov 3 in UTC.
    expect(shortDay("2026-11-03T04:00:00.000Z", NY, "2026-11-30")).toBe("Nov 2");
    expect(shortDay("2024-06-15", NY, "2026-11-30")).toBe("Jun 15, 2024");
  });

  it("names the older cards at a column's foot", () => {
    expect(olderLabel("quote_sent", 412)).toBe("Old quotes, no answer (412)");
    expect(olderLabel("inbound", 3)).toBe("Older leads (3)");
    expect(olderLabel("hot", 1)).toBe("Older leads (1)");
    expect(olderLabel("estimate_booked", 2)).toBe("Older (2)");
  });

  it("reads the lost and approved quotes that could be in the range, and all of them for all time", () => {
    expect(closedSince(days90)).toBe(`updated_at.gte."${days90.start}",sent_at.gte."${days90.start}",approved_at.gte."${days90.start}",converted_at.gte."${days90.start}",created_at.gte."${days90.start}"`);
    expect(approvedSince(days90)).toContain(`approved_at.gte."${days90.start}"`);
    expect(approvedSince(days90)).toContain(`and(approved_at.is.null,sent_at.gte."${days90.start}")`);
    expect(closedSince(all)).toBeNull();
    expect(approvedSince(all)).toBeNull();
  });
});

describe("how long ago a past client's last job was", () => {
  it("counts days under a year, then years and months", () => {
    expect(agoText(0)).toBe("Today");
    expect(agoText(1)).toBe("1 day ago");
    expect(agoText(45)).toBe("45 days ago");
    expect(agoText(364)).toBe("364 days ago");
    expect(agoText(365)).toBe("1 year ago");
    expect(agoText(365 + 31)).toBe("1 year, 1 month ago");
    expect(agoText(2 * 365 + 92)).toBe("2 years, 3 months ago");
    expect(agoText(1095)).toBe("3 years ago");
  });
});

describe("the quotes list's date range", () => {
  it("goes by the day a quote was sent, or started if it wasn't", () => {
    expect(quoteDateFilter(days90)).toBe(`and(sent_at.gte."${days90.start}",sent_at.lt."${days90.end}"),and(sent_at.is.null,created_at.gte."${days90.start}",created_at.lt."${days90.end}")`);
  });

  it("filters nothing for all time", () => {
    expect(quoteDateFilter(all)).toBeNull();
    expect(quoteDateFilter(null)).toBeNull();
  });
});

describe("scrolling the sales board sideways", () => {
  const spot = { deltaX: 0, deltaY: 100, overHead: false, columnScrolls: false as boolean | null, boardScrolls: true, pageScrolls: false };

  it("turns the wheel sideways over a header, the background, or a column that all fits", () => {
    expect(wheelSideways({ ...spot, overHead: true, columnScrolls: true })).toBe(100);
    expect(wheelSideways({ ...spot, columnScrolls: null })).toBe(100);
    expect(wheelSideways({ ...spot, columnScrolls: false, deltaY: -40 })).toBe(-40);
  });

  it("lets the page scroll first, down to the board's scrollbar, except over a column's header", () => {
    expect(wheelSideways({ ...spot, pageScrolls: true })).toBeNull();
    expect(wheelSideways({ ...spot, columnScrolls: null, pageScrolls: true })).toBeNull();
    expect(wheelSideways({ ...spot, overHead: true, pageScrolls: true })).toBe(100);
  });

  it("leaves a column with more cards to scroll through them", () => {
    expect(wheelSideways({ ...spot, columnScrolls: true })).toBeNull();
  });

  it("leaves a sideways swipe, and a board that all fits, to the browser", () => {
    expect(wheelSideways({ ...spot, deltaX: 120, deltaY: 30 })).toBeNull();
    expect(wheelSideways({ ...spot, boardScrolls: false })).toBeNull();
    expect(wheelSideways({ ...spot, deltaY: 0 })).toBeNull();
  });
});

describe("cards brought in from Customer Factor and GoHighLevel", () => {
  it("are history: a CF estimate's or a GHL deal's quote, never the app's own", () => {
    expect(isImportedQuote("cf:est:C424:2026-05-01")).toBe(true);
    expect(isImportedQuote("ghl:deal:o1")).toBe(true);
    expect(isImportedQuote(null)).toBe(false);
    expect(isImportedQuote("jobber:12")).toBe(false);
  });

  it("a deal opens its client, as a deal isn't a quote to open; the rest open their own page", () => {
    expect(cardLink({ kind: "quote", id: "q1", deal: true, clientId: "c1" })).toBe("/clients/c1");
    expect(cardLink({ kind: "quote", id: "q1", deal: false, clientId: "c1" })).toBe("/quotes/q1");
    expect(cardLink({ kind: "quote", id: "q1", deal: true, clientId: null })).toBe("/quotes/q1");
    expect(cardLink({ kind: "request", id: "r1", deal: false, clientId: null })).toBe("/requests/r1");
  });
});

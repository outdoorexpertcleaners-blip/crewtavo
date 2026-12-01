import { describe, expect, it } from "vitest";
import { resolveRange } from "../src/reports";
import {
  BEFORE_TRACKING,
  cardDate,
  countsAsSale,
  doneOn,
  inListRange,
  isDealQuote,
  isListRangeKey,
  jobBrand,
  leadDate,
  LIST_RANGES,
  listRange,
  NOT_A_DEAL_QUOTE,
  pastClients,
  splitByRange,
  trackedSource,
  type ClientQuote,
  type DoneJob,
} from "../src/salesDates";

const NY = "America/New_York";

describe("the date ranges the sales board and lists filter by", () => {
  it("offers the six, in order", () => {
    expect(LIST_RANGES.map((r) => r.label)).toEqual(["This week", "This month", "Last 90 days", "Since June 1, 2026", "This year", "All time"]);
    expect(isListRangeKey("90d")).toBe(true);
    expect(isListRangeKey("last_year")).toBe(false);
    expect(isListRangeKey(null)).toBe(false);
  });

  it("starts a week on Monday, in the company's time zone", () => {
    // Monday Nov 30, 2026: the week is just today.
    expect(listRange("week", "2026-11-30", NY)).toMatchObject({ from: "2026-11-30", to: "2026-11-30", start: "2026-11-30T05:00:00.000Z", end: "2026-12-01T05:00:00.000Z" });
    // Sunday Nov 29: back to Monday Nov 23.
    expect(listRange("week", "2026-11-29", NY)).toMatchObject({ from: "2026-11-23", to: "2026-11-29" });
    // Wednesday, over a new month.
    expect(listRange("week", "2026-07-01", NY).from).toBe("2026-06-29");
  });

  it("works out this month, the last 90 days, since June 1 and this year", () => {
    // Midnight Nov 1, 2026 is still daylight time in New York (the clocks go back at 2 am).
    expect(listRange("month", "2026-11-30", NY)).toMatchObject({ from: "2026-11-01", start: "2026-11-01T04:00:00.000Z" });
    expect(listRange("90d", "2026-11-30", NY)).toMatchObject({ from: "2026-09-02", to: "2026-11-30" });
    expect(listRange("since_tracking", "2026-11-30", NY)).toMatchObject({ from: "2026-06-01", start: "2026-06-01T04:00:00.000Z", label: "Since June 1, 2026" });
    expect(listRange("year", "2026-11-30", NY)).toMatchObject({ from: "2026-01-01", start: "2026-01-01T05:00:00.000Z" });
    // Before June 1 there's nothing since then but today.
    expect(listRange("since_tracking", "2026-05-20", NY).from).toBe("2026-05-20");
  });

  it("goes by the company's zone, not UTC", () => {
    expect(listRange("month", "2026-11-30", "Pacific/Kiritimati").start).toBe("2026-10-31T10:00:00.000Z");
    expect(listRange("month", "2026-11-30", "UTC").start).toBe("2026-11-01T00:00:00.000Z");
  });

  it("has no ends for all time", () => {
    expect(listRange("all", "2026-11-30", NY)).toMatchObject({ from: null, to: "2026-11-30", start: null, end: null, label: "All time" });
  });

  it("says whether an instant is in it", () => {
    const week = listRange("week", "2026-11-30", NY);
    expect(inListRange("2026-11-30T05:00:00.000Z", week)).toBe(true);
    // 11:59 pm on Sunday Nov 29 in New York.
    expect(inListRange("2026-11-30T04:59:00.000Z", week)).toBe(false);
    expect(inListRange("2026-12-01T05:00:00.000Z", week)).toBe(false);
    expect(inListRange(null, week)).toBe(false);
    const all = listRange("all", "2026-11-30", NY);
    expect(inListRange("2019-03-01T12:00:00.000Z", all)).toBe(true);
    expect(inListRange(null, all)).toBe(true);
  });

  it("is a Metrics range too: Since June 1, 2026", () => {
    expect(resolveRange("since_tracking", "2026-11-30", NY)).toMatchObject({ from: "2026-06-01", to: "2026-11-30", days: 183, label: "Since June 1, 2026" });
  });
});

describe("the date a card on the sales board stands for", () => {
  const base = { created_at: "2025-04-02T16:00:00.000Z", updated_at: "2026-11-29T03:00:00.000Z" };

  it("is a lead's own date, never when it was last saved", () => {
    expect(cardDate({ kind: "request", stage: "inbound", ...base })).toEqual({ at: base.created_at, word: "Came in" });
    expect(cardDate({ kind: "request", stage: "remote_quote", ...base }).at).toBe(base.created_at);
  });

  it("is the day a quote was started while it's being priced", () => {
    expect(cardDate({ kind: "quote", stage: "estimate_booked", ...base })).toEqual({ at: base.created_at, word: "Started" });
  });

  it("is the day a quote was sent in Quote Sent", () => {
    expect(cardDate({ kind: "quote", stage: "quote_sent", ...base, sent_at: "2025-04-03T16:00:00.000Z" })).toEqual({ at: "2025-04-03T16:00:00.000Z", word: "Sent" });
    expect(cardDate({ kind: "quote", stage: "quote_sent", ...base, sent_at: null }).at).toBe(base.created_at);
  });

  it("is the approval in Closed-Won, else when it became a job, else sent", () => {
    expect(cardDate({ kind: "quote", stage: "won", ...base, sent_at: "2025-04-03T16:00:00Z", approved_at: "2025-04-10T16:00:00Z", converted_at: "2025-04-12T16:00:00Z" })).toEqual({ at: "2025-04-10T16:00:00Z", word: "Won" });
    expect(cardDate({ kind: "quote", stage: "won", ...base, sent_at: "2025-04-03T16:00:00Z", converted_at: "2025-04-12T16:00:00Z" }).at).toBe("2025-04-12T16:00:00Z");
    expect(cardDate({ kind: "quote", stage: "won", ...base, sent_at: "2025-04-03T16:00:00Z" }).at).toBe("2025-04-03T16:00:00Z");
  });

  it("is the day the job was done in Job Completed", () => {
    expect(cardDate({ kind: "quote", stage: "completed", ...base, approved_at: "2025-04-10T16:00:00Z", converted_at: "2025-04-12T16:00:00Z", done_at: "2025-05-01T18:00:00Z" })).toEqual({ at: "2025-05-01T18:00:00Z", word: "Done" });
    expect(cardDate({ kind: "quote", stage: "completed", ...base, converted_at: "2025-04-12T16:00:00Z" }).at).toBe("2025-04-12T16:00:00Z");
  });

  it("is when the app's own quote was marked lost, and a Customer Factor estimate's own day", () => {
    expect(cardDate({ kind: "quote", stage: "lost", ...base, sent_at: "2025-04-03T16:00:00Z" })).toEqual({ at: base.updated_at, word: "Lost" });
    expect(cardDate({ kind: "quote", stage: "lost", ...base, sent_at: "2025-04-03T16:00:00Z", source_id: "cf:est:C12:2025-04-03" }).at).toBe("2025-04-03T16:00:00Z");
    expect(cardDate({ kind: "quote", stage: "lost", ...base, source_id: "cf:est:C12:2025-04-02" }).at).toBe(base.created_at);
  });
});

describe("old quotes with no answer", () => {
  it("are the ones dated before the range, kept apart from those in it", () => {
    const range = listRange("90d", "2026-11-30", NY);
    const quotes = [
      { id: "new", at: "2026-11-03T16:00:00Z" },
      { id: "edge", at: "2026-09-02T04:00:00.000Z" },
      { id: "old", at: "2026-09-02T03:59:59.000Z" },
      { id: "ancient", at: "2021-05-01T16:00:00Z" },
    ];
    const { shown, older } = splitByRange(quotes, (q) => q.at, range);
    expect(shown.map((q) => q.id)).toEqual(["new", "edge"]);
    expect(older.map((q) => q.id)).toEqual(["old", "ancient"]);
  });

  it("are none in all time", () => {
    expect(splitByRange([{ at: "2019-01-01T00:00:00Z" }], (q) => q.at, listRange("all", "2026-11-30", NY)).older).toEqual([]);
  });
});

describe("repeat clients and who's due to rebook", () => {
  const today = "2026-11-30";
  const job = (clientId: string, doneOn: string, extra: Partial<DoneJob> = {}): DoneJob => ({ clientId, client: `Client ${clientId}`, jobId: `${clientId}-${doneOn}`, title: "House washing", doneOn, total: 450, services: ["House Washing"], ...extra });
  const run = (jobs: DoneJob[], quotes: ClientQuote[] = [], busy: string[] = [], brand: "washing" | "lights" | "all" = "all") => pastClients({ jobs, quotes, busy: new Set(busy), today, brand });
  const ids = (rows: Array<{ clientId: string }>) => rows.map((r) => r.clientId);

  it("puts a last job exactly 365 or 1,095 days ago in Rebook, and 364 or 1,096 not", () => {
    const r = run([job("a", "2025-11-30"), job("b", "2023-12-01"), job("c", "2025-12-01"), job("d", "2023-11-30")]);
    expect(ids(r.rebook)).toEqual(["a", "b"]);
    expect(r.rebook[0]).toMatchObject({ days: 365, lastOn: "2025-11-30" });
    expect(r.rebook[1]).toMatchObject({ days: 1095 });
    // c (364 days, one year of work) is neither; d (over 3 years) isn't shown at all.
    expect(ids(r.repeat)).toEqual([]);
  });

  it("calls work in two or more calendar years a repeat client, not two jobs in one year", () => {
    const r = run([job("a", "2025-04-01"), job("a", "2026-05-01"), job("b", "2026-03-01"), job("b", "2026-09-01")]);
    expect(ids(r.repeat)).toEqual(["a"]);
    expect(r.repeat[0]).toMatchObject({ years: [2025, 2026], jobs: 2, lastOn: "2026-05-01" });
  });

  it("counts every year once, oldest first, and shows the last job's total and services", () => {
    const r = run([job("a", "2026-10-01", { total: 900, services: ["Roof Cleaning", "Driveway Cleaning"] }), job("a", "2024-05-01"), job("a", "2024-08-01"), job("a", "2022-05-01")]);
    expect(r.repeat[0]).toMatchObject({ years: [2022, 2024, 2026], jobs: 4, last: { total: 900, services: ["Roof Cleaning", "Driveway Cleaning"] } });
  });

  it("puts a repeat client due again in Rebook, once", () => {
    const r = run([job("a", "2023-06-01"), job("a", "2025-06-01")]);
    expect(ids(r.rebook)).toEqual(["a"]);
    expect(r.rebook[0].years).toEqual([2023, 2025]);
    expect(ids(r.repeat)).toEqual([]);
  });

  it("leaves out anyone with an open quote since their last job", () => {
    for (const status of ["draft", "sent", "changes_requested", "approved"]) {
      const r = run([job("a", "2024-06-01"), job("a", "2025-06-01"), job("b", "2025-01-01"), job("b", "2026-06-01")], [{ clientId: "a", on: "2026-10-01", status }, { clientId: "b", on: "2026-10-01", status }]);
      expect(ids(r.rebook)).toEqual([]);
      expect(ids(r.repeat)).toEqual([]);
    }
  });

  it("doesn't count the estimate their last job came from, or older quotes", () => {
    // Customer Factor's accepted estimate on the day of the job, and one sent long before.
    const r = run([job("a", "2025-06-01")], [{ clientId: "a", on: "2025-06-01", status: "approved" }, { clientId: "a", on: "2024-03-01", status: "sent" }]);
    expect(ids(r.rebook)).toEqual(["a"]);
  });

  it("takes someone quoted since out of Rebook even when they said no, but keeps a repeat client", () => {
    const r = run([job("a", "2025-06-01"), job("b", "2024-06-01"), job("b", "2025-06-01")], [{ clientId: "a", on: "2026-09-01", status: "lost" }, { clientId: "b", on: "2026-09-01", status: "lost" }]);
    expect(ids(r.rebook)).toEqual([]);
    expect(ids(r.repeat)).toEqual(["b"]);
  });

  it("ignores archived quotes", () => {
    expect(ids(run([job("a", "2025-06-01")], [{ clientId: "a", on: "2026-09-01", status: "archived" }]).rebook)).toEqual(["a"]);
  });

  it("leaves out anyone with an open request or a job under way", () => {
    const r = run([job("a", "2025-06-01"), job("b", "2024-06-01"), job("b", "2026-06-01")], [], ["a", "b"]);
    expect(r).toEqual({ repeat: [], rebook: [] });
  });

  it("goes by one brand's jobs when the board shows one pipeline", () => {
    const lights = { title: "Christmas light installation", services: ["Basic Roofline Package"] };
    const jobs = [job("a", "2024-12-01", lights), job("a", "2025-12-01", lights), job("a", "2025-06-01")];
    expect(ids(run(jobs, [], [], "lights").repeat)).toEqual(["a"]);
    // Washing alone: one job, 548 days ago.
    expect(ids(run(jobs, [], [], "washing").rebook)).toEqual(["a"]);
    expect(run(jobs, [], [], "washing").rebook[0].lastOn).toBe("2025-06-01");
    expect(jobBrand({ title: "Wreaths", services: [] })).toBe("lights");
    expect(jobBrand({ title: "Customer Factor job", services: ["House Washing"] })).toBe("washing");
  });

  it("lists the newest last job first", () => {
    const r = run([job("a", "2024-01-05"), job("b", "2025-02-01"), job("c", "2024-09-09")]);
    expect(ids(r.rebook)).toEqual(["b", "c", "a"]);
  });

  it("dates a job by its last finished visit, else its own date, in the company's zone", () => {
    expect(doneOn({ created_at: "2025-06-01T16:00:00Z", visits: [] }, NY)).toBe("2025-06-01");
    expect(doneOn({ created_at: "2025-06-01T16:00:00Z", visits: [{ completed_at: "2025-06-03T01:00:00Z" }, { completed_at: "2025-06-02T15:00:00Z" }] }, NY)).toBe("2025-06-02");
  });
});

describe("lead sources before tracking", () => {
  it("say Before tracking for anyone who came in before June 1, 2026", () => {
    expect(trackedSource("Facebook", "2026-05-31T23:00:00.000Z", NY)).toBe(BEFORE_TRACKING);
    expect(trackedSource("Facebook", "2026-06-01T04:00:00.000Z", NY)).toBe("Facebook");
    expect(trackedSource("Google", "2021-03-10", NY)).toBe("Before tracking");
    expect(trackedSource("Google", "2026-06-01", NY)).toBe("Google");
    expect(trackedSource("Google", null, NY)).toBe("Google");
  });

  it("go by the company's own day: 11 pm May 31 in New York is still before", () => {
    expect(trackedSource("Website", "2026-06-01T03:00:00.000Z", NY)).toBe(BEFORE_TRACKING);
  });
});

describe("the date a lead source goes by", () => {
  const cfClient = "2021-04-02T16:00:00.000Z";
  const ghlLead = { created_at: "2026-08-10T15:00:00.000Z" };

  it("is the lead's own date, not when Customer Factor first had the client", () => {
    // A 2021 CF client who came back through a tracked GoHighLevel lead in August 2026.
    expect(leadDate([ghlLead], cfClient)).toBe(ghlLead.created_at);
    expect(trackedSource("Facebook", leadDate([ghlLead], cfClient, "2026-08-12T15:00:00.000Z"), NY)).toBe("Facebook");
  });

  it("for a quote, is the latest lead on or before it was sent", () => {
    const old = { created_at: "2025-03-01T15:00:00.000Z" };
    expect(leadDate([ghlLead, old], cfClient, "2026-08-12T15:00:00.000Z")).toBe(ghlLead.created_at);
    expect(leadDate([ghlLead, old], cfClient, "2025-04-01T15:00:00.000Z")).toBe(old.created_at);
    // A quote sent before any lead goes by when the client came in: Before tracking here.
    expect(trackedSource("Facebook", leadDate([ghlLead], cfClient, "2024-05-01T15:00:00.000Z"), NY)).toBe(BEFORE_TRACKING);
  });

  it("without a lead, is when the client came in", () => {
    expect(leadDate([], cfClient)).toBe(cfClient);
    expect(leadDate(null, null)).toBeNull();
    // For a client: their first lead.
    expect(leadDate([ghlLead, { created_at: "2025-03-01T15:00:00.000Z" }], cfClient)).toBe("2025-03-01T15:00:00.000Z");
  });
});

describe("which quotes are sales", () => {
  // Midnight starting June 1, 2026 in New York is 4 am UTC (daylight time).
  const est = (at: string, sent: string | null = at) => ({ source_id: "cf:est:C424:2026-06-01", created_at: at, sent_at: sent });

  it("leaves out Customer Factor's estimates from June 1 on, in the business's time zone", () => {
    expect(countsAsSale(est("2026-06-01T03:59:59.000Z"), NY)).toBe(true);
    expect(countsAsSale(est("2026-06-01T04:00:00.000Z"), NY)).toBe(false);
    expect(countsAsSale(est("2026-11-02T16:00:00.000Z"), NY)).toBe(false);
    // By the day it was sent, else the day it was started.
    expect(countsAsSale(est("2026-07-01T16:00:00.000Z", "2026-05-30T16:00:00.000Z"), NY)).toBe(true);
    expect(countsAsSale(est("2026-05-30T16:00:00.000Z", null), NY)).toBe(true);
    expect(countsAsSale(est("2026-06-02T16:00:00.000Z", null), NY)).toBe(false);
    // New York by default.
    expect(countsAsSale(est("2026-06-01T03:59:59.000Z"))).toBe(true);
    // Another zone's midnight.
    expect(countsAsSale(est("2026-06-01T03:59:59.000Z"), "UTC")).toBe(false);
  });

  it("counts everything else: the deals, the app's own quotes and other imports' quotes", () => {
    expect(countsAsSale({ source_id: "ghl:deal:o1", created_at: "2026-11-02T16:00:00.000Z", sent_at: "2026-11-02T16:00:00.000Z" }, NY)).toBe(true);
    expect(countsAsSale({ source_id: null, created_at: "2026-11-02T16:00:00.000Z", sent_at: null }, NY)).toBe(true);
    expect(countsAsSale({ created_at: "2026-11-02T16:00:00.000Z" }, NY)).toBe(true);
    expect(countsAsSale({ source_id: "jobber:123", created_at: "2026-11-02T16:00:00.000Z" }, NY)).toBe(true);
  });

  it("tells a deal's quote by its source ID", () => {
    expect(isDealQuote("ghl:deal:o1")).toBe(true);
    expect(isDealQuote("ghl:opp:o1")).toBe(false);
    expect(isDealQuote("cf:est:C1:2026-06-01")).toBe(false);
    expect(isDealQuote(null)).toBe(false);
    expect(NOT_A_DEAL_QUOTE).toBe('source_id.is.null,source_id.not.like."ghl:deal:*"');
  });
});

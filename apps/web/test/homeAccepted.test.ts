/**
 * The Accepted card's read (features/home/glance/data.ts loadAccepted) when its database filter
 * misbehaves and lets the Customer Factor and GoHighLevel imports through: the card still gets only
 * the app's own quotes (and imported ones approved in the app), and the read stops at ACCEPTED_MOST
 * rows rather than downloading the whole import.
 */
import { acceptedQuotes } from "@crewtavo/core/homeDashboard";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb, type Row } from "./fakeDb";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  api: {},
  supabase: () => state.db,
}));
const { ACCEPTED_MOST, loadAccepted } = await import("../src/features/home/glance/data");

const COMPANY = "c1";
const quote = (id: string, over: Row): Row => ({
  id, company_id: COMPANY, number: null, title: "House wash", status: "approved", total: 450, brand: "washing", is_template: false,
  created_at: "2026-12-01T12:00:00Z", approved_at: "2026-12-01T12:00:00Z", converted_at: null, source_id: null, change_order_for: null,
  client_id: `cl-${id}`, deposit_amount: 0, deposit_invoice_id: null, signed: 450, client: { display_name: `Client ${id}` }, services: [{ name: "House Washing" }], ...over,
});

let db: FakeDb;
beforeEach(() => {
  // 1,500 imported approved estimates (dated when they were approved in CF or GHL), with no approval record.
  const imported = Array.from({ length: 1500 }, (_, n) => quote(`cf${n}`, { source_id: n % 3 ? `cf:est:C${n}:2025-05-01` : `ghl:deal:${n}`, signed: null, approved_at: `2025-${String(1 + (n % 12)).padStart(2, "0")}-15T12:00:00Z`, status: n % 2 ? "approved" : "converted" }));
  db = new FakeDb({
    quotes: [
      quote("app", { approved_at: "2026-12-10T12:00:00Z" }),
      quote("cf-approved-here", { source_id: "cf:est:C9:2026-11-01", signed: 900, total: 900, approved_at: "2026-12-11T12:00:00Z" }),
      ...imported,
    ],
    jobs: imported.map((q) => ({ id: `j-${q.id}`, company_id: COMPANY, number: 1, status: "active", quote_id: q.id, created_at: "2026-12-13T12:00:00Z", visits: [] })),
    invoices: [],
  });
  // The filter misbehaving: or() lets every row through.
  const from = db.from.bind(db);
  db.from = (table: string) => Object.assign(from(table), { or() { return this; } });
  state.db = db;
});

describe("the Accepted card when its database filter lets imported quotes through", () => {
  it("drops every imported quote without an approval made in the app", async () => {
    const quotes = await loadAccepted(COMPANY);
    expect(quotes.map((q) => q.id).sort()).toEqual(["app", "cf-approved-here"]);
    const card = acceptedQuotes(quotes, "both");
    expect(card).toMatchObject({ count: 2, value: 1350, toConvert: 2, toSchedule: 0 });
  });

  it("reads at most ACCEPTED_MOST quotes, newest first, and looks up no jobs for imported ones", async () => {
    await loadAccepted(COMPANY);
    const reads = db.requests.filter((r) => r.table === "quotes");
    expect(reads.reduce((n, r) => n + r.sent, 0)).toBeLessThanOrEqual(ACCEPTED_MOST);
    expect(reads[0]).toMatchObject({ from: 0, to: ACCEPTED_MOST - 1, order: "approved_at.desc,converted_at.desc,created_at.desc,id.asc" });
    expect(db.requests.filter((r) => r.table === "jobs")).toEqual([]);
  });
});

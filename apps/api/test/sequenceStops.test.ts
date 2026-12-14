/**
 * Sequences (services/sequences.ts): a follow-up ends as soon as its quote is answered, and a lead's
 * texts as soon as the lead moves on, not at the run's next step. Others keep going. A quote
 * accepted or declined starts the sequences for that, by brand and once per quote.
 */
import { describe, expect, it } from "vitest";
import type { Db } from "../src/lib/supabase";
import { endAnswered, startNew } from "../src/services/sequences";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

const CO = "00000000-0000-0000-0000-0000000000c0";
const run = (id: string, sequence: string, type: string, subject: string, status = "active") => ({ id, company_id: CO, sequence_id: sequence, subject_type: type, subject_id: subject, step: 1, status, log: [] });

describe("ending runs whose record moved on", () => {
  it("stops follow-ups for answered quotes and texts for leads that moved on, and leaves the rest", async () => {
    const db = memoryDb({
      sequences: [{ id: "followup", trigger: "quote.sent" }, { id: "dialing", trigger: "request.created" }, { id: "review", trigger: "job.completed" }],
      quotes: [{ id: "q-approved", status: "approved" }, { id: "q-open", status: "sent" }],
      requests: [{ id: "r-moved", status: "new", stage: "hot" }, { id: "r-new", status: "new", stage: "inbound" }],
      sequence_runs: [
        run("1", "followup", "quote", "q-approved"),
        run("2", "followup", "quote", "q-open"),
        run("3", "followup", "quote", "q-approved", "paused"),
        run("4", "dialing", "request", "r-moved"),
        run("5", "dialing", "request", "r-new"),
        run("6", "review", "job", "j-1"),
        run("7", "followup", "quote", "q-approved", "done"),
      ],
    });
    const ended = await endAnswered(memoryClient(db) as unknown as Db, new Date("2026-11-18T20:00:00Z"));
    expect(ended).toBe(3);
    const status = Object.fromEntries(db.tables.sequence_runs!.map((r) => [r.id, r.status]));
    expect(status).toEqual({ 1: "stopped", 2: "active", 3: "stopped", 4: "stopped", 5: "active", 6: "active", 7: "done" });
    expect(db.tables.sequence_runs!.find((r) => r.id === "1")).toMatchObject({ ended_reason: "The quote was answered", log: [{ note: "The quote was answered" }] });
    expect(db.tables.sequence_runs!.find((r) => r.id === "4")!.ended_reason).toBe("The lead was moved past Inbound Lead");
  });

  it("stops a quote.sent follow-up once the quote is accepted, by approval or straight to a job, or declined", async () => {
    const db = memoryDb({
      sequences: [{ id: "followup", trigger: "quote.sent" }],
      quotes: [{ id: "q-approved", status: "approved" }, { id: "q-job", status: "converted" }, { id: "q-lost", status: "lost" }],
      requests: [],
      sequence_runs: [run("1", "followup", "quote", "q-approved"), run("2", "followup", "quote", "q-job"), run("3", "followup", "quote", "q-lost")],
    });
    expect(await endAnswered(memoryClient(db) as unknown as Db, new Date())).toBe(3);
    expect(db.tables.sequence_runs!.every((r) => r.status === "stopped" && r.ended_reason === "The quote was answered")).toBe(true);
  });

  it("keeps an accepted or declined quote's run going until the quote changes its mind", async () => {
    const db = memoryDb({
      sequences: [{ id: "thanks", trigger: "quote.accepted" }, { id: "sorry", trigger: "quote.declined" }],
      quotes: [{ id: "q-approved", status: "approved" }, { id: "q-job", status: "converted" }, { id: "q-lost", status: "lost" }, { id: "q-again", status: "sent" }],
      requests: [],
      sequence_runs: [
        run("1", "thanks", "quote", "q-approved"),
        run("2", "thanks", "quote", "q-job"),
        run("3", "thanks", "quote", "q-lost"),
        run("4", "sorry", "quote", "q-lost"),
        run("5", "sorry", "quote", "q-again"),
        run("6", "sorry", "quote", "q-approved"),
      ],
    });
    expect(await endAnswered(memoryClient(db) as unknown as Db, new Date())).toBe(3);
    const status = Object.fromEntries(db.tables.sequence_runs!.map((r) => [r.id, r.status]));
    expect(status).toEqual({ 1: "active", 2: "active", 3: "stopped", 4: "active", 5: "stopped", 6: "stopped" });
  });

  it("stops a run whose quote was deleted", async () => {
    const db = memoryDb({ sequences: [{ id: "followup", trigger: "quote.sent" }], quotes: [], requests: [], sequence_runs: [run("1", "followup", "quote", "gone")] });
    expect(await endAnswered(memoryClient(db) as unknown as Db, new Date())).toBe(1);
    expect(db.tables.sequence_runs![0]).toMatchObject({ status: "stopped", ended_reason: "The record was deleted" });
  });
});

describe("starting runs for accepted and declined quotes", () => {
  // sequence_runs is unique per sequence and record, as the database's unique (sequence_id, subject_id).
  const once = (table: string, op: string, payload: Record<string, unknown> | Array<Record<string, unknown>>, db: ReturnType<typeof memoryDb>) => {
    if (table !== "sequence_runs" || op !== "insert") return null;
    const row = (Array.isArray(payload) ? payload[0] : payload)!;
    return db.tables.sequence_runs!.some((r) => r.sequence_id === row.sequence_id && r.subject_id === row.subject_id) ? "duplicate key value violates unique constraint" : null;
  };
  const event = (id: number, verb: string, subject: string) => ({ id, company_id: CO, verb, subject_type: "quote", subject_id: subject });

  it("starts each by brand, once per quote, and leaves the quote.sent ones alone", async () => {
    const db = memoryDb({
      sequence_cursors: [{ company_id: CO, last_activity_id: 0 }],
      sequences: [
        { id: "thanks-washing", company_id: CO, enabled: true, brand: "washing", trigger: "quote.accepted" },
        { id: "sorry-any", company_id: CO, enabled: true, brand: null, trigger: "quote.declined" },
        { id: "followup", company_id: CO, enabled: true, brand: null, trigger: "quote.sent" },
        { id: "off", company_id: CO, enabled: false, brand: null, trigger: "quote.accepted" },
      ],
      quotes: [
        { id: "q-wash", company_id: CO, client_id: "c1", brand: "washing", lines: [] },
        { id: "q-lights", company_id: CO, client_id: "c2", brand: "lights", lines: [] },
        { id: "q-lost", company_id: CO, client_id: "c3", brand: "lights", lines: [] },
      ],
      activity: [
        event(1, "quote.approved", "q-wash"),
        // Approved, then turned into a job: still one thank-you.
        event(2, "quote.converted", "q-wash"),
        // Lights isn't washing's to thank.
        event(3, "quote.approved", "q-lights"),
        event(4, "quote.lost", "q-lost"),
        event(5, "quote.changes_requested", "q-lights"),
      ],
      sequence_runs: [],
    });
    db.refuse = (table, op, payload) => once(table, op, payload, db);
    expect(await startNew(memoryClient(db) as unknown as Db, CO)).toBe(2);
    expect(db.tables.sequence_runs!.map((r) => [r.sequence_id, r.subject_id, r.brand])).toEqual([["thanks-washing", "q-wash", "washing"], ["sorry-any", "q-lost", "lights"]]);
    expect(db.tables.sequence_cursors![0]!.last_activity_id).toBe(4);
  });

  it("starts an accepted quote's sequence for a quote turned straight into a job", async () => {
    const db = memoryDb({
      sequence_cursors: [{ company_id: CO, last_activity_id: 0 }],
      sequences: [{ id: "thanks", company_id: CO, enabled: true, brand: null, trigger: "quote.accepted" }],
      quotes: [{ id: "q-job", company_id: CO, client_id: "c1", brand: "washing", lines: [] }],
      activity: [event(1, "quote.converted", "q-job")],
      sequence_runs: [],
    });
    expect(await startNew(memoryClient(db) as unknown as Db, CO)).toBe(1);
    expect(db.tables.sequence_runs![0]).toMatchObject({ sequence_id: "thanks", subject_id: "q-job", client_id: "c1" });
  });

  it("starts nothing for what happened more than a day ago, so switching a sequence on doesn't reach back", async () => {
    const old = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString();
    const db = memoryDb({
      sequence_cursors: [{ company_id: CO, last_activity_id: 0 }],
      sequences: [{ id: "sorry", company_id: CO, enabled: true, brand: null, trigger: "quote.declined" }],
      quotes: [{ id: "q-old", company_id: CO, client_id: "c1", brand: "washing", lines: [] }, { id: "q-new", company_id: CO, client_id: "c2", brand: "washing", lines: [] }],
      activity: [{ ...event(1, "quote.lost", "q-old"), created_at: old }, { ...event(2, "quote.lost", "q-new"), created_at: new Date().toISOString() }],
      sequence_runs: [],
    });
    expect(await startNew(memoryClient(db) as unknown as Db, CO)).toBe(1);
    expect(db.tables.sequence_runs!.map((r) => r.subject_id)).toEqual(["q-new"]);
    expect(db.tables.sequence_cursors![0]!.last_activity_id).toBe(2);
  });

  it("doesn't thank a client again when a change order is approved", async () => {
    const db = memoryDb({
      sequence_cursors: [{ company_id: CO, last_activity_id: 0 }],
      sequences: [{ id: "thanks", company_id: CO, enabled: true, brand: null, trigger: "quote.accepted" }],
      quotes: [{ id: "q-change", company_id: CO, client_id: "c1", brand: "washing", lines: [], change_order_for: "job-1" }],
      activity: [event(1, "quote.approved", "q-change")],
      sequence_runs: [],
    });
    expect(await startNew(memoryClient(db) as unknown as Db, CO)).toBe(0);
    expect(db.tables.sequence_runs).toEqual([]);
  });
});

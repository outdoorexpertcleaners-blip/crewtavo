/**
 * Bringing in past texts from Quo (services/quoHistory.ts): pages through each line's texts, files
 * them on the clients whose numbers they are (a contact's on the contact's client), skips numbers
 * nobody here has and group texts, maps direction and status, never keeps a text twice (whether it
 * was brought in before or came through the app live), slows down when Quo says to, and stops with a
 * cursor when its time is up. Quo is a stand-in fetch; the database a stand-in store that keeps rows.
 * Nothing here can notify anyone: the store has no way to, and only messages rows are written.
 */
import { describe, expect, it } from "vitest";
import { postQuoMessage } from "../src/lib/quo";
import { historyCursor, historyStatus, importQuoHistory, otherParty, ownerIndex, sameSend, type HistoryOwners, type HistoryRow, type HistoryStore } from "../src/services/quoHistory";

const wash = { id: "PNwash", number: "+14044349990", name: "Main Wash Line" };
const lights = { id: "PNlights", number: "+14703007296", name: "Main Lighting Line" };
const NOW = Date.parse("2026-12-01T12:00:00Z");

type Msg = Record<string, unknown>;
const text = (id: string, over: Partial<Msg> = {}): Msg => ({
  id, conversationId: "CN1", direction: "incoming", from: "+14705550101", to: [wash.number], text: `hello ${id}`, status: "received",
  createdAt: "2026-10-01T15:00:00Z", updatedAt: "2026-10-01T15:00:00Z", media: [], phoneNumberId: wash.id, ...over,
});

/** Quo: each line's texts in pages of `size`; `busy` answers 429 that many times first. */
function quo(byLine: Record<string, Msg[]>, size = 2, busy = 0) {
  const asked: URL[] = [];
  let refusals = busy;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(url);
    expect(url.host).toBe("api.quo.com");
    expect(init?.method ?? "GET").toBe("GET");
    if (refusals > 0) {
      refusals--;
      return new Response(JSON.stringify({ message: "Too many requests" }), { status: 429, headers: { "retry-after": "1" } });
    }
    const all = byLine[url.searchParams.get("phoneNumberId") ?? ""] ?? [];
    const start = Number(url.searchParams.get("after") ?? 0);
    const next = start + size < all.length ? String(start + size) : null;
    return Response.json({ data: all.slice(start, start + size), nextCursor: next });
  }) as typeof fetch;
  return { fetcher, asked };
}

/** A row the app already had: Quo's id or another key, and for a text it sent, what it said and when. */
type Kept = Pick<HistoryRow, "client_id" | "external_id"> & Partial<Pick<HistoryRow, "direction" | "body" | "created_at">>;

function store(owners: HistoryOwners, kept: Kept[] = []) {
  const rows: HistoryRow[] = [];
  const s: HistoryStore = {
    owners: async () => owners,
    existing: async (ids) => [...kept, ...rows].filter((r) => ids.includes(r.external_id)),
    // As the unique index: one row per "quo:" id in the company, whoever it's under.
    insert: async (add) => {
      const fresh = add.filter((r) => !rows.some((k) => k.external_id === r.external_id));
      rows.push(...fresh);
      return fresh.length;
    },
    sentFromApp: async (clientIds, from, to) =>
      kept.filter((k) => k.direction === "out" && k.body && k.created_at && clientIds.includes(k.client_id) && k.created_at >= from && k.created_at <= to)
        .map((k) => ({ client_id: k.client_id, body: k.body!, created_at: k.created_at! })),
  };
  return { s, rows };
}

function clock() {
  let t = NOW;
  const slept: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; }, slept, tick: (ms: number) => (t += ms) };
}

const owners: HistoryOwners = {
  clients: [{ id: "cl-jane", phone: "(470) 555-0101" }, { id: "cl-bob", phone: "470.555.0102" }],
  contacts: [{ client_id: "cl-bob", name: "Bob's wife", phone: "+1 470 555 0103" }],
};

async function run(over: { byLine: Record<string, Msg[]>; dryRun?: boolean; kept?: Kept[]; busy?: number; budgetMs?: number; size?: number; lines?: { washing?: typeof wash; lights?: typeof lights } }) {
  const lines = over.lines ?? { washing: wash, lights };
  const { fetcher, asked } = quo(over.byLine, over.size, over.busy);
  const { s, rows } = store(owners, over.kept);
  const c = clock();
  const result = await importQuoHistory({ apiKey: "quo-key", companyId: "co-1", lines, store: s, dryRun: over.dryRun ?? false, cursor: historyCursor(12, lines, NOW), fetcher, now: c.now, sleep: c.sleep, budgetMs: over.budgetMs });
  return { result, rows, asked, slept: c.slept };
}

describe("bringing in past texts from Quo", () => {
  it("pages through each line and files texts on the clients, in and out, with the line and Quo's time", async () => {
    const { result, rows, asked } = await run({
      byLine: {
        [wash.id]: [
          text("AC1"),
          text("AC2", { direction: "outgoing", from: wash.number, to: ["+14705550101"], status: "delivered", createdAt: "2026-10-01T15:05:00Z" }),
          text("AC3", { direction: "outgoing", from: wash.number, to: ["+14705550102"], status: "undelivered", conversationId: "CN2" }),
        ],
        [lights.id]: [text("AC4", { from: "+14705550102", to: [lights.number], phoneNumberId: lights.id, conversationId: "CN3" })],
      },
    });
    expect(result.more).toBe(false);
    expect(rows.map((r) => [r.external_id, r.client_id, r.direction, r.status, r.line])).toEqual([
      ["quo:AC1", "cl-jane", "in", "received", "washing"],
      ["quo:AC2", "cl-jane", "out", "delivered", "washing"],
      ["quo:AC3", "cl-bob", "out", "failed", "washing"],
      ["quo:AC4", "cl-bob", "in", "received", "lights"],
    ]);
    expect(rows[0]).toMatchObject({ company_id: "co-1", channel: "sms", body: "hello AC1", sent_by: null, from_phone: "+14705550101", created_at: "2026-10-01T15:00:00.000Z" });
    expect(rows[1]!.from_phone).toBeNull();
    expect(result.lines.washing).toMatchObject({ messages: 3, filed: 3, conversations: 2, unknown: 0 });
    expect(result.lines.lights).toMatchObject({ messages: 1, filed: 1 });
    // Two pages on the wash line, one on the lights line; only the line's texts since 12 months ago.
    expect(asked).toHaveLength(3);
    expect(asked[0]!.pathname).toBe("/messages");
    expect(asked[0]!.searchParams.get("createdAt[gt]")).toBe("2025-12-01T12:00:00.000Z");
    expect(asked[1]!.searchParams.get("after")).toBe("2");
  });

  it("skips numbers nobody here has, group texts and empty ones, and counts them", async () => {
    const { result, rows } = await run({
      byLine: {
        [wash.id]: [
          text("AC1", { from: "+14705559999" }),
          text("AC2", { from: "+14705559999" }),
          text("AC3", { direction: "outgoing", from: wash.number, to: ["+14705550101", "+14705550102"] }),
          text("AC4", { text: "", media: [] }),
          text("AC5", { text: "", media: [{ url: "https://x/y.jpg", type: "image/jpeg" }] }),
        ],
      },
    });
    expect(rows.map((r) => r.external_id)).toEqual(["quo:AC5"]);
    expect(rows[0]!.body).toMatch(/picture/);
    expect(result.lines.washing).toMatchObject({ messages: 5, filed: 1, unknown: 2, unknown_numbers: 1, skipped: 2 });
  });

  it("files a contact's text on the contact's client, with their name", async () => {
    const { rows } = await run({ byLine: { [wash.id]: [text("AC1", { from: "+14705550103" })] } });
    expect(rows).toEqual([expect.objectContaining({ client_id: "cl-bob", from_name: "Bob's wife", direction: "in" })]);
  });

  it("never keeps a text twice: brought in before, or already here from the app or the webhook", async () => {
    const byLine = { [wash.id]: [text("AC1"), text("AC2"), text("AC3")] };
    const { result, rows } = await run({ byLine, kept: [{ client_id: "cl-jane", external_id: "quo:AC1" }, { client_id: "cl-other", external_id: "AC2" }] });
    expect(rows.map((r) => r.external_id)).toEqual(["quo:AC3"]);
    expect(result.lines.washing).toMatchObject({ filed: 1, already: 2 });

    // Pressed again with everything already in: nothing new.
    const lines = { washing: wash };
    const { fetcher } = quo(byLine);
    const { s, rows: again } = store(owners, [{ client_id: "cl-jane", external_id: "quo:AC1" }, { client_id: "cl-jane", external_id: "quo:AC2" }, { client_id: "cl-jane", external_id: "quo:AC3" }]);
    const c = clock();
    const second = await importQuoHistory({ apiKey: "k", companyId: "co-1", lines, store: s, dryRun: false, cursor: historyCursor(12, lines, NOW), fetcher, now: c.now, sleep: c.sleep });
    expect(again).toHaveLength(0);
    expect(second.lines.washing).toMatchObject({ filed: 0, already: 3 });
  });

  it("puts a text on one client only when two have the number, the one added first, so merging them never meets it twice", async () => {
    const twice: HistoryOwners = { clients: [{ id: "cl-old", phone: "4705550101" }, { id: "cl-new", phone: "+1 470 555 0101" }], contacts: [{ client_id: "cl-x", name: "Pat", phone: "4705550101" }] };
    const lines = { washing: wash };
    const { fetcher } = quo({ [wash.id]: [text("AC1"), text("AC2", { direction: "outgoing", from: wash.number, to: ["+14705550101"] })] });
    const { s, rows } = store(twice);
    const c = clock();
    const result = await importQuoHistory({ apiKey: "k", companyId: "co-1", lines, store: s, dryRun: false, cursor: historyCursor(12, lines, NOW), fetcher, now: c.now, sleep: c.sleep });
    expect(rows.map((r) => [r.external_id, r.client_id])).toEqual([["quo:AC1", "cl-old"], ["quo:AC2", "cl-old"]]);
    expect(result.lines.washing).toMatchObject({ filed: 2, already: 0 });
  });

  it("doesn't bring in again a text the app sent without keeping Quo's id: an autopay text, or one sent to the client and a contact", async () => {
    const { result, rows } = await run({
      byLine: {
        [wash.id]: [
          // Kept as "autopay:…" with the stop line Quo's copy doesn't have.
          text("AC1", { direction: "outgoing", from: wash.number, to: ["+14705550101"], text: "Your autopay is set up.", createdAt: "2026-10-01T15:00:10Z" }),
          // One text to Bob and his wife: the app kept only Bob's id (AC2), so the wife's copy (AC3) has no id here.
          text("AC2", { direction: "outgoing", from: wash.number, to: ["+14705550102"], text: "We're on our way!", createdAt: "2026-10-02T15:00:00Z" }),
          text("AC3", { direction: "outgoing", from: wash.number, to: ["+14705550103"], text: "We're on our way!", createdAt: "2026-10-02T15:00:01Z" }),
          // Same words, but a day later: a new text.
          text("AC4", { direction: "outgoing", from: wash.number, to: ["+14705550102"], text: "We're on our way!", createdAt: "2026-10-03T15:00:00Z" }),
          // What the client sent, with the same words: never mistaken for one the app sent.
          text("AC5", { from: "+14705550101", text: "Your autopay is set up.", createdAt: "2026-10-01T15:01:00Z" }),
        ],
      },
      kept: [
        { client_id: "cl-jane", external_id: "autopay:inv-1:invite", direction: "out", body: "Your autopay is set up.\nReply STOP to opt out", created_at: "2026-10-01T15:00:00Z" },
        { client_id: "cl-bob", external_id: "AC2", direction: "out", body: "We're on our way!", created_at: "2026-10-02T15:00:00Z" },
      ],
    });
    expect(rows.map((r) => r.external_id)).toEqual(["quo:AC4", "quo:AC5"]);
    expect(result.lines.washing).toMatchObject({ filed: 2, already: 3 });
  });

  it("a check only counts: nothing is written", async () => {
    const { result, rows } = await run({ dryRun: true, byLine: { [wash.id]: [text("AC1"), text("AC2", { from: "+14705559999" })] } });
    expect(rows).toHaveLength(0);
    expect(result.dry_run).toBe(true);
    expect(result.lines.washing).toMatchObject({ messages: 2, filed: 1, unknown: 1 });
  });

  it("leaves texts from the last few minutes, and older than the window, alone", async () => {
    const { rows } = await run({ byLine: { [wash.id]: [text("AC1", { createdAt: "2026-12-01T11:58:00Z" }), text("AC2", { createdAt: "2025-06-01T00:00:00Z" }), text("AC3")] } });
    expect(rows.map((r) => r.external_id)).toEqual(["quo:AC3"]);
  });

  it("waits (a little at random) and tries again when Quo says to slow down, and asks about 4 times a second at most", async () => {
    const { rows, slept, asked } = await run({ busy: 2, byLine: { [wash.id]: [text("AC1"), text("AC2"), text("AC3"), text("AC4"), text("AC5")] } });
    expect(rows).toHaveLength(5);
    const backoffs = slept.filter((ms) => ms >= 1000);
    expect(backoffs).toHaveLength(2);
    expect(backoffs.every((ms) => ms < 1250)).toBe(true);
    // Two refused, three pages on the wash line, one (empty) on the lights line.
    expect(asked).toHaveLength(6);
    // Between asks: a quarter of a second, leaving most of Quo's 10 a second for the app's own sends.
    expect(slept.filter((ms) => ms < 1000).every((ms) => ms <= 250)).toBe(true);
    expect(slept.filter((ms) => ms < 1000).length).toBeGreaterThan(0);
  });

  it("stops when its time is up and carries on from the cursor on the next press", async () => {
    const msgs = Array.from({ length: 6 }, (_, i) => text(`AC${i + 1}`));
    const lines = { washing: wash };
    const { fetcher } = quo({ [wash.id]: msgs });
    const { s, rows } = store(owners);
    const c = clock();
    // Each page takes half a second here; the press may work for one second.
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => (c.tick(500), fetcher(input, init))) as typeof fetch;
    const first = await importQuoHistory({ apiKey: "k", companyId: "co-1", lines, store: s, dryRun: false, cursor: historyCursor(12, lines, NOW), fetcher: slow, now: c.now, sleep: c.sleep, budgetMs: 1000 });
    expect(first.more).toBe(true);
    expect(rows.length).toBeLessThan(6);
    let cursor = first.cursor;
    for (let i = 0; i < 5 && cursor.lines.washing && !cursor.lines.washing.done; i++) {
      cursor = (await importQuoHistory({ apiKey: "k", companyId: "co-1", lines, store: s, dryRun: false, cursor, fetcher: slow, now: c.now, sleep: c.sleep, budgetMs: 1000 })).cursor;
    }
    expect(rows.map((r) => r.external_id)).toEqual(msgs.map((m) => `quo:${m.id}`));
  });

  it("stops with a cursor, not an error, when Quo keeps saying to slow down", async () => {
    const { result, rows } = await run({ busy: 10, byLine: { [wash.id]: [text("AC1")] } });
    expect(rows).toHaveLength(0);
    expect(result.more).toBe(true);
    expect(result.note).toMatch(/slow down/);
  });

  it("refuses with Quo's reason when the key is wrong", async () => {
    const lines = { washing: wash };
    const { s } = store(owners);
    const fetcher = (async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })) as unknown as typeof fetch;
    await expect(importQuoHistory({ apiKey: "bad", companyId: "co-1", lines, store: s, dryRun: true, cursor: historyCursor(12, lines, NOW), fetcher, sleep: async () => {} })).rejects.toThrow(/API key/);
  });
});

describe("whose a number is", () => {
  it("goes by the last 10 digits, a client's own phone before a contact's", () => {
    const find = ownerIndex({ clients: [{ id: "a", phone: "+1 (470) 555-0101" }], contacts: [{ client_id: "b", name: "Sam", phone: "4705550101" }, { client_id: "c", name: "Kim", phone: "470-555-0104" }] });
    expect(find("+14705550101")).toEqual({ client_id: "a", from_name: null });
    expect(find("14705550104")).toEqual({ client_id: "c", from_name: "Kim" });
    expect(find("+14705550199")).toBeNull();
    expect(find("Anonymous")).toBeNull();
  });

  it("is the other person, never the business's own line; a group text has none", () => {
    const own = new Set(["4044349990", "4703007296"]);
    expect(otherParty({ direction: "incoming", from: "+14705550101", to: [wash.number] }, own)).toBe("+14705550101");
    expect(otherParty({ direction: "outgoing", from: wash.number, to: [wash.number, "+14705550101"] }, own)).toBe("+14705550101");
    expect(otherParty({ direction: "outgoing", from: wash.number, to: ["+14705550101", "+14705550102"] }, own)).toBeNull();
  });

  it("takes a text in Quo and one the app sent as the same only with the same words, minutes apart", () => {
    const app = { body: "See you Tuesday.\n\nReply STOP to opt out", created_at: "2026-10-01T15:00:00Z" };
    expect(sameSend({ body: "See you  Tuesday.", created_at: "2026-10-01T15:03:00Z" }, app)).toBe(true);
    expect(sameSend({ body: "See you Tuesday.", created_at: "2026-10-01T15:06:00Z" }, app)).toBe(false);
    expect(sameSend({ body: "See you Wednesday.", created_at: "2026-10-01T15:00:00Z" }, app)).toBe(false);
  });

  it("maps Quo's statuses onto the ones messages allows", () => {
    expect(historyStatus({ direction: "incoming", status: "received" })).toBe("received");
    expect(historyStatus({ direction: "outgoing", status: "queued" })).toBe("sent");
    expect(historyStatus({ direction: "outgoing", status: "sent" })).toBe("sent");
    expect(historyStatus({ direction: "outgoing", status: "delivered" })).toBe("delivered");
    expect(historyStatus({ direction: "outgoing", status: "undelivered" })).toBe("failed");
  });
});

describe("a text sent while past texts are coming in", () => {
  const line = { id: "PNwash", number: "+14044349990", name: "Main Wash Line" };

  it("waits and tries again when Quo says too many asks at once, and sends once", async () => {
    let asks = 0;
    const fetcher = (async () => (++asks < 3 ? new Response(JSON.stringify({ message: "Too many requests" }), { status: 429 }) : Response.json({ data: { id: "AC9" } }, { status: 202 }))) as unknown as typeof fetch;
    const waited: number[] = [];
    const res = await postQuoMessage("k", line, { to: "4705550101", body: "On our way" }, fetcher, async (ms) => { waited.push(ms); });
    expect(res).toEqual({ sent: true, id: "AC9" });
    expect(asks).toBe(3);
    expect(waited).toHaveLength(2);
  });

  it("gives up after three tries and says why", async () => {
    let asks = 0;
    const fetcher = (async () => (asks++, new Response("{}", { status: 429 }))) as unknown as typeof fetch;
    const res = await postQuoMessage("k", line, { to: "4705550101", body: "On our way" }, fetcher, async () => {});
    expect(res).toMatchObject({ sent: false, status: 429 });
    expect(asks).toBe(3);
  });

  it("doesn't try again when Quo refuses for another reason", async () => {
    let asks = 0;
    const fetcher = (async () => (asks++, new Response("{}", { status: 402 }))) as unknown as typeof fetch;
    const res = await postQuoMessage("k", line, { to: "4705550101", body: "On our way" }, fetcher, async () => {});
    expect(res).toMatchObject({ sent: false, status: 402 });
    expect(asks).toBe(1);
  });
});

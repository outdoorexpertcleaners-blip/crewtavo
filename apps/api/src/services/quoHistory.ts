/**
 * Bringing in past texts from Quo (Apps → Quo, "Bring in past texts"; POST /api/apps/quo/history in
 * routes/quo.ts): the business's old conversations on its two lines, put on each client's timeline
 * in Messages as if they had come through the app all along.
 *
 * It only ever reads from Quo and writes messages here. It never sends a text, rings the bell, tells
 * the crew, starts an automation or a sequence, marks a sequence as replied to, or acts on a STOP in
 * an old text: messages has no triggers, and nothing here calls receiveText (services/inboundTexts.ts),
 * which does all of that for a text that has just come in.
 *
 * Whose a text is goes by the other person's number, the last 10 digits, as an incoming text is filed
 * (receiveText, textsOff.ts phoneKey): a client's own phone first; else a contact's phone, on that
 * contact's client. Each old text goes on ONE client only: when several have the number (the same
 * person entered twice, say), the one added first. So merging those two clients later never finds
 * the same text on both. Only clients already in the app get texts: a number nobody here knows is
 * skipped and counted, never made into a client or an unknown number. Group texts (more than one
 * other person) are skipped and counted too.
 *
 * Each text is kept with external_id "quo:<Quo's id>". A text is counted as already in the app and
 * left alone when it's here under Quo's own id (one the app sent through Quo, or one Quo posted to
 * the webhook), under "quo:<id>" (brought in before), or, for a text the business sent, when that
 * client already has a text sent from the app with the same words within a few minutes of it (some
 * app sends keep no Quo id, or only the first person's when one text went to several). So pressing it
 * again, or the live webhook, never makes a second copy. A unique index
 * (202612010015001_quo_history.sql) backs that up.
 *
 * Old texts don't count as waiting on a reply in Messages: the inbox passes over "quo:" rows when it
 * decides whose turn it is (features/messages/MessagesPage.tsx).
 *
 * Quo allows 10 requests a second for each API key, and the app's own sends use the same key: pages
 * are asked for about 4 a second, leaving room for those, and when Quo says to slow down (429) it
 * waits, a little longer each time, and tries again. Each press works for about 40 seconds at most
 * and hands back a cursor; the page presses again with it until every line is done.
 */
import type { Brand } from "@crewtavo/core/pipeline";
import type { QuoSettings } from "@crewtavo/core/quo";
import { quoMessagesPage, QuoProblem, type QuoMessage, type QuoMessagesPage } from "../lib/quo";
import type { Db } from "../lib/supabase";
import { phoneKey } from "./textsOff";

export const HISTORY_MONTHS_MAX = 24;
/** How long one press keeps working before it hands back a cursor (Railway cuts a request off at a minute or so). */
export const HISTORY_BUDGET_MS = 40_000;
/** Texts newer than this are left to the live webhook, so the two never race over the same text. */
export const HISTORY_RECENT_MS = 5 * 60_000;
/** Time between two asks of Quo: about 4 a second, well under its 10, so texts the app sends meanwhile still go. */
const GAP_MS = 250;
/** Tries at one page when Quo says to slow down. */
const TRIES = 4;
/** How close in time a text sent from the app and the same text in Quo are taken to be one text. */
export const SAME_SEND_MS = 5 * 60_000;
/** How Quo's ids are kept here. */
export const QUO_HISTORY_PREFIX = "quo:";

/** Where a run stopped: the window it covers (fixed on the first press) and each line's place in Quo's list. */
export interface HistoryCursor {
  since: string;
  until: string;
  lines: Partial<Record<Brand, { after: string | null; done: boolean }>>;
}

/** What one press found on a line. */
export interface HistoryCounts {
  /** Conversations seen in this press (one that spans two presses counts in both). */
  conversations: number;
  messages: number;
  /** Texts filed (or, on a check, that would be). Each on one client. */
  filed: number;
  already: number;
  /** Texts with a number nobody here has, and how many such numbers. */
  unknown: number;
  unknown_numbers: number;
  /** Group texts, and texts with no words or pictures. */
  skipped: number;
}

export interface HistoryResult {
  dry_run: boolean;
  more: boolean;
  cursor: HistoryCursor;
  lines: Partial<Record<Brand, HistoryCounts>>;
  /** Why it stopped before the time was up, when Quo kept saying to slow down. */
  note: string | null;
}

/** A client's own phone, or a contact's, as the store gives them, the clients added first first. */
export interface HistoryOwners {
  clients: Array<{ id: string; phone: string | null }>;
  contacts: Array<{ client_id: string; name: string; phone: string | null }>;
}

/** A row for public.messages. */
export interface HistoryRow {
  company_id: string;
  client_id: string;
  channel: "sms";
  direction: "in" | "out";
  status: "received" | "sent" | "delivered" | "failed";
  body: string;
  external_id: string;
  sent_by: null;
  from_phone: string | null;
  from_name: string | null;
  line: Brand;
  created_at: string;
}

/** The database, as the import uses it (the real one in historyStore, a stand-in in the tests). */
export interface HistoryStore {
  owners(): Promise<HistoryOwners>;
  /** The rows among these external ids (Quo's raw ids and "quo:" ones) the company already has. */
  existing(externalIds: string[]): Promise<Array<{ client_id: string | null; external_id: string }>>;
  /** Adds rows, quietly passing over any already there. How many were added. */
  insert(rows: HistoryRow[]): Promise<number>;
  /** Texts these clients sent from the app (not ones brought in from Quo) between two moments. */
  sentFromApp(clientIds: string[], from: string, to: string): Promise<Array<{ client_id: string; body: string; created_at: string }>>;
}

/** Whose number this is: the one client a text with it goes under, and the contact's name when it's a contact's. Null when nobody here has it. */
export type OwnerIndex = (phone: string) => { client_id: string; from_name: string | null } | null;

/**
 * Phone → owner, by the last 10 digits: a client's own phone first, else a contact's (as receiveText
 * files them). When several have it, the first in the list (the store lists the clients added first
 * first), so a text is only ever on one client.
 */
export function ownerIndex(owners: HistoryOwners): OwnerIndex {
  const clients = new Map<string, string>();
  for (const c of owners.clients) {
    const key = phoneKey(c.phone);
    if (key.length >= 10 && !clients.has(key)) clients.set(key, c.id);
  }
  const contacts = new Map<string, { client_id: string; from_name: string | null }>();
  for (const c of owners.contacts) {
    const key = phoneKey(c.phone);
    if (key.length >= 10 && !contacts.has(key)) contacts.set(key, { client_id: c.client_id, from_name: c.name.slice(0, 200) || null });
  }
  return (phone) => {
    const key = phoneKey(phone);
    if (key.length < 10) return null;
    const own = clients.get(key);
    if (own) return { client_id: own, from_name: null };
    return contacts.get(key) ?? null;
  };
}

/** Words of a text, for telling whether two are the same text: spaces evened out. */
const words = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Whether a text in Quo is one the app sent and already shows: the same client, within a few
 * minutes, and the same words (one may have a line the other hasn't, like the "Reply STOP" line).
 */
export function sameSend(quo: { body: string; created_at: string }, app: { body: string; created_at: string }): boolean {
  if (Math.abs(Date.parse(quo.created_at) - Date.parse(app.created_at)) > SAME_SEND_MS) return false;
  const a = words(quo.body);
  const b = words(app.body);
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

/** Quo's status for a text, in the words messages.status allows. */
export function historyStatus(m: Pick<QuoMessage, "direction" | "status">): HistoryRow["status"] {
  if (m.direction === "incoming") return "received";
  if (m.status === "delivered") return "delivered";
  if (m.status === "failed" || m.status === "undelivered") return "failed";
  return "sent";
}

/** The other person in a text: who sent it, or who it went to (not the business's own lines). Null for a group text. */
export function otherParty(m: Pick<QuoMessage, "direction" | "from" | "to">, ownKeys: ReadonlySet<string>): string | null {
  const others = (m.direction === "incoming" ? [m.from] : m.to).filter((n) => n && !ownKeys.has(phoneKey(n)));
  const unique = [...new Map(others.map((n) => [phoneKey(n) || n, n])).values()];
  return unique.length === 1 ? unique[0]! : null;
}

/** What a text says, or a note when it was only a picture. Null when there's nothing to keep. */
export function historyBody(m: Pick<QuoMessage, "text" | "media">): string | null {
  const text = m.text.trim() ? m.text.slice(0, 10_000) : "";
  if (text) return text;
  return m.media > 0 ? "(A picture or file. Open Quo to see it.)" : null;
}

/** The first press's window: the last `months` months, up to a few minutes ago (newer texts are the webhook's). */
export function historyCursor(months: number, lines: QuoSettings["lines"], now = Date.now()): HistoryCursor {
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - Math.min(Math.max(Math.round(months), 1), HISTORY_MONTHS_MAX));
  const out: HistoryCursor = { since: since.toISOString(), until: new Date(now - HISTORY_RECENT_MS).toISOString(), lines: {} };
  for (const brand of ["washing", "lights"] as const) if (lines[brand]) out.lines[brand] = { after: null, done: false };
  return out;
}

const emptyCounts = (): HistoryCounts => ({ conversations: 0, messages: 0, filed: 0, already: 0, unknown: 0, unknown_numbers: 0, skipped: 0 });

export interface HistoryOptions {
  apiKey: string;
  companyId: string;
  lines: QuoSettings["lines"];
  store: HistoryStore;
  dryRun: boolean;
  cursor: HistoryCursor;
  fetcher?: typeof fetch;
  /** The clock and a pause, for the tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
}

/**
 * One press: pages through each line's texts from where the cursor left off, files the clients' (or,
 * on a dry run, only counts them), and stops when every line is done or the time is up.
 */
export async function importQuoHistory(opts: HistoryOptions): Promise<HistoryResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + (opts.budgetMs ?? HISTORY_BUDGET_MS);
  const cursor: HistoryCursor = { since: opts.cursor.since, until: opts.cursor.until, lines: { ...opts.cursor.lines } };
  const result: HistoryResult = { dry_run: opts.dryRun, more: false, cursor, lines: {}, note: null };
  const ownKeys = new Set(Object.values(opts.lines).map((l) => phoneKey(l!.number)).filter(Boolean));
  const owners = ownerIndex(await opts.store.owners());
  const until = Date.parse(cursor.until);
  let last = 0;

  const page = async (lineId: string, after: string | null): Promise<QuoMessagesPage> => {
    let res: QuoMessagesPage = { ok: false, status: null, retryAfter: null, reason: "" };
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const wait = last + GAP_MS - now();
      if (wait > 0) await sleep(wait);
      last = now();
      res = await quoMessagesPage(opts.apiKey, { phoneNumberId: lineId, since: cursor.since, after }, opts.fetcher);
      if (res.ok || (res.status !== 429 && res.status !== null && res.status < 500)) return res;
      // Too many asks, or Quo (or the way there) stumbled: wait as it says, or longer each time, plus a
      // little at random (as Quo asks), so the app's own sends get their turn.
      const backoff = (res.retryAfter ?? 2 ** attempt) * 1000 + Math.floor(Math.random() * 250);
      if (attempt === TRIES - 1 || now() + backoff > deadline) return res;
      await sleep(backoff);
    }
    return res;
  };

  for (const brand of ["washing", "lights"] as const) {
    const line = opts.lines[brand];
    const place = cursor.lines[brand];
    if (!place || place.done) continue;
    // A line taken off since the first press: nothing more to read on it.
    if (!line) {
      cursor.lines[brand] = { ...place, done: true };
      continue;
    }
    const counts = (result.lines[brand] = emptyCounts());
    const conversations = new Set<string>();
    const unknownNumbers = new Set<string>();
    while (!place.done && now() < deadline) {
      const got = await page(line.id, place.after);
      if (!got.ok) {
        if (got.status === 429 || got.status === null || got.status >= 500) {
          result.note = "Quo asked the app to slow down, so it stopped for now. Wait a minute, then press \"Carry on\" to pick up where it stopped.";
          break;
        }
        throw new QuoProblem(got.reason);
      }
      const rows: HistoryRow[] = [];
      for (const m of got.messages) {
        const at = Date.parse(m.createdAt);
        if (at > until || at <= Date.parse(cursor.since)) continue;
        if (m.phoneNumberId && m.phoneNumberId !== line.id) continue;
        counts.messages++;
        if (m.conversationId) conversations.add(m.conversationId);
        const other = otherParty(m, ownKeys);
        const body = historyBody(m);
        if (!other || !body) {
          counts.skipped++;
          continue;
        }
        const owner = owners(other);
        if (!owner) {
          counts.unknown++;
          unknownNumbers.add(phoneKey(other) || other);
          continue;
        }
        rows.push({
          company_id: opts.companyId, client_id: owner.client_id, channel: "sms", direction: m.direction === "incoming" ? "in" : "out", status: historyStatus(m),
          body, external_id: `${QUO_HISTORY_PREFIX}${m.id}`, sent_by: null, from_phone: m.direction === "incoming" ? other.slice(0, 40) : null,
          from_name: m.direction === "incoming" ? owner.from_name : null, line: brand, created_at: new Date(at).toISOString(),
        });
      }
      if (rows.length) {
        const rawIds = [...new Set(rows.map((r) => r.external_id.slice(QUO_HISTORY_PREFIX.length)))];
        const found = new Set((await opts.store.existing([...rawIds, ...rawIds.map((id) => `${QUO_HISTORY_PREFIX}${id}`)])).map((f) => f.external_id));
        // Kept under Quo's own id (sent from the app, or come in through the webhook) or brought in before: already here, whoever it's under.
        let fresh = rows.filter((r) => !found.has(r.external_id) && !found.has(r.external_id.slice(QUO_HISTORY_PREFIX.length)));
        // Sent from the app without Quo's id kept (or with only the first person's, when it went to several): the same words, same client, same few minutes.
        const outs = fresh.filter((r) => r.direction === "out");
        if (outs.length) {
          const times = outs.map((r) => Date.parse(r.created_at));
          const sent = await opts.store.sentFromApp(
            [...new Set(outs.map((r) => r.client_id))],
            new Date(Math.min(...times) - SAME_SEND_MS).toISOString(),
            new Date(Math.max(...times) + SAME_SEND_MS).toISOString(),
          );
          if (sent.length) fresh = fresh.filter((r) => r.direction !== "out" || !sent.some((s) => s.client_id === r.client_id && sameSend(r, s)));
        }
        counts.already += rows.length - fresh.length;
        if (opts.dryRun) counts.filed += fresh.length;
        else if (fresh.length) {
          const added = await opts.store.insert(fresh);
          counts.filed += added;
          counts.already += fresh.length - added;
        }
      }
      place.after = got.next;
      if (!got.next) place.done = true;
    }
    counts.conversations = conversations.size;
    counts.unknown_numbers = unknownNumbers.size;
    if (result.note) break;
  }
  result.more = Object.values(cursor.lines).some((l) => l && !l.done);
  return result;
}

/** The real database for the import: the company's clients and contacts, and its messages. */
export function historyStore(admin: Db, companyId: string): HistoryStore {
  const fail = (what: string, error: { message: string } | null) => {
    if (error) throw new Error(`Couldn't ${what}: ${error.message}`);
  };
  return {
    async owners() {
      const clients: HistoryOwners["clients"] = [];
      const contacts: HistoryOwners["contacts"] = [];
      for (let from = 0; ; from += 1000) {
        // The clients added first first: a number two clients have goes on the older one.
        const { data, error } = await admin.from("clients").select("id, phone").eq("company_id", companyId).not("phone", "is", null).order("created_at").order("id").range(from, from + 999);
        fail("read the clients", error);
        clients.push(...(data ?? []));
        if ((data ?? []).length < 1000) break;
      }
      for (let from = 0; ; from += 1000) {
        const { data, error } = await admin.from("client_contacts").select("client_id, name, phone").eq("company_id", companyId).not("phone", "is", null).order("created_at").order("id").range(from, from + 999);
        fail("read the clients' contacts", error);
        contacts.push(...(data ?? []));
        if ((data ?? []).length < 1000) break;
      }
      return { clients, contacts };
    },
    async existing(ids) {
      const out: Array<{ client_id: string | null; external_id: string }> = [];
      for (let i = 0; i < ids.length; i += 100) {
        const { data, error } = await admin.from("messages").select("client_id, external_id").eq("company_id", companyId).in("external_id", ids.slice(i, i + 100)).limit(1000);
        fail("check which texts are already here", error);
        for (const row of data ?? []) if (row.external_id) out.push({ client_id: row.client_id, external_id: row.external_id });
      }
      return out;
    },
    async sentFromApp(clientIds, from, to) {
      const out: Array<{ client_id: string; body: string; created_at: string }> = [];
      for (let i = 0; i < clientIds.length; i += 100) {
        const { data, error } = await admin.from("messages").select("client_id, body, created_at, external_id").eq("company_id", companyId).eq("channel", "sms").eq("direction", "out")
          .in("client_id", clientIds.slice(i, i + 100)).gte("created_at", from).lte("created_at", to).limit(2000);
        fail("check which texts the app sent", error);
        for (const row of data ?? []) if (row.client_id && !row.external_id?.startsWith(QUO_HISTORY_PREFIX)) out.push({ client_id: row.client_id, body: row.body, created_at: row.created_at });
      }
      return out;
    },
    async insert(rows) {
      const { error } = await admin.from("messages").insert(rows);
      if (!error) return rows.length;
      // Another press got some of them in first (the unique index): one at a time, passing over those.
      if (error.code !== "23505") fail("keep the texts", error);
      let added = 0;
      for (const row of rows) {
        const one = await admin.from("messages").insert(row);
        if (!one.error) added++;
        else if (one.error.code !== "23505") fail("keep a text", one.error);
      }
      return added;
    },
  };
}

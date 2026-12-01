/**
 * Sales pipeline: leads and quotes as a board in the business's GoHighLevel stages (core
 * pipeline.ts), for one brand (washing or Christmas lights) or both. Drag a lead between the first
 * five stages to say where it is, a lead to "Quote Sent" to start its quote, a draft there to send
 * it, a sent quote to "Closed-Won" to mark it approved (keeping its template and contract, as "Mark
 * approved" on the quote does), or anything open to "Closed-Lost". A quote that offers options
 * (quote_options) is approved from its own page, where the office says which option they chose;
 * until it's signed, its value here is its cheapest option's (quotes/options.ts listPrice), as on
 * the quotes list.
 *
 * A date range (This week … All time; Last 90 days at first) picks the cards by the real business
 * date their stage stands for (core salesDates.ts cardDate: a lead's own date, the day a quote was
 * sent, approved or lost, the day its job was done), never by when the record was last saved: the
 * records brought in from Customer Factor and GoHighLevel were all saved the night they came in.
 * Open leads and quotes dated before the range aren't lost: each column lists them at its foot
 * ("Old quotes, no answer"). Two read-only columns follow Closed-Won, about history rather than the
 * range: Repeat clients and Rebook (core salesDates.ts pastClients). The board scrolls sideways
 * every way a person might try (boardScroll.ts).
 *
 * The numbers match GoHighLevel's: its deals come in every night as quotes of their own (core
 * cfGhlImport.ts, "deal quotes"), dated the day each deal was made, so for "Since June 1, 2026" the
 * Closed-Won column adds up to GoHighLevel's won deals, and the header's "won" is that column's
 * total. Customer Factor's estimates from June 1 on are the same sales again, so they're left off the
 * board (core salesDates.ts countsAsSale); the app's own quotes are on it as always. Cards brought in
 * from Customer Factor or GoHighLevel are history: they can't be dragged (the database would refuse
 * the change anyway: only the nightly import changes how they stand), and a deal's card opens its
 * client, as a deal isn't a quote to open.
 */
import type { Json } from "@crewtavo/core/database";
import { PIPELINE_STAGES, isLeadStage, quoteBrand, quoteStage, requestBrand, requestStage, type Brand, type PipelineStage } from "@crewtavo/core/pipeline";
import { cardDate, countsAsSale, doneOn, isDealQuote, pastClients, splitByRange, type ClientQuote, type DoneJob, type ListRange, type PastClient } from "@crewtavo/core/salesDates";
import { localDate } from "@crewtavo/core/time";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { confirm } from "@/components/ui/Confirm";
import { DateRangeSelect, useListRange } from "@/components/ui/DateRangeSelect";
import { Icon } from "@/components/ui/Icon";
import { BackLink, PageHeader } from "@/components/ui/PageHeader";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { statusText } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { formatMoney, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { useSession } from "@/lib/session";
import { toast, type ToastTone } from "@/lib/toast";
import { ALREADY_ANSWERED, listPrice, withOptionLines } from "../quotes/options";
import { optionsNote } from "../quotes/QuotesPage";
import { SendDialog } from "../quotes/SendDialog";
import { useSidewaysScroll } from "./boardScroll";

interface Card {
  kind: "request" | "quote";
  id: string;
  status: string;
  number: number | null;
  title: string;
  client: string;
  email: string | null;
  phone: string | null;
  value: number | null;
  /** The value is its cheapest option's: it offers options and isn't signed yet. */
  from: boolean;
  /** The real date its stage stands for, and the word before it on the card ("Sent"). */
  at: string;
  word: string;
  /** How many options a quote offers. */
  options: number;
  /** The option shown first; once it's signed, the one chosen, which its value is for. */
  option: { name: string; tier: string | null } | null;
  stage: PipelineStage;
  brand: Brand;
  /** Where the lead came from (the client's lead source), as GoHighLevel's cards show it. */
  source: string | null;
  /** Brought in from Customer Factor or GoHighLevel: history that can't be moved on the board. */
  history: boolean;
  /** A GoHighLevel deal (core cfGhlImport.ts): its card opens the client (`clientId`). */
  deal: boolean;
  clientId: string | null;
}
type ColumnKey = PipelineStage;

const PICK_ON_QUOTE = "Open the quote to pick the option they chose.";

/** Where a card opens: a lead its request, a quote its page, a GoHighLevel deal its client. */
export function cardLink(card: Pick<Card, "kind" | "id" | "deal" | "clientId">): string {
  if (card.kind === "request") return `/requests/${card.id}`;
  return card.deal && card.clientId ? `/clients/${card.clientId}` : `/quotes/${card.id}`;
}

/** Whether a quote was brought in from Customer Factor or GoHighLevel (its source_id "cf:…" or "ghl:…"). */
export const isImportedQuote = (sourceId: string | null | undefined) => Boolean(sourceId?.startsWith("cf:") || sourceId?.startsWith("ghl:"));

/**
 * Why a card dropped on a column can't move there from the board, or null when it can: a quote that
 * offers options is approved on its own page, which asks which option they chose. (Options added
 * since the board was read are caught as it's approved.)
 */
export function moveRefusal(card: Pick<Card, "kind" | "options">, to: ColumnKey): string | null {
  return card.kind === "quote" && to === "won" && card.options > 0 ? PICK_ON_QUOTE : null;
}

/** Each stage's header color, as the business's GoHighLevel pipelines color them. */
const STAGE_COLOR: Record<PipelineStage, string> = {
  inbound: "#cddcf6", hot: "#f5cfd0", reached_out: "#fbdcc9", estimate_booked: "#cfe6d4", remote_quote: "#d8dce2",
  quote_sent: "#d8dce2", won: "#cfe6d4", lost: "#d8dce2", completed: "#d8dce2",
};
/** GoHighLevel's names for the two pipelines, one per brand. */
const PIPELINE_NAME: Record<Brand, string> = { washing: "Leads → Sales Pipeline", lights: "Leads → Sales Pipeline (Christmas)" };
const REQUEST_SOURCE: Record<string, string> = { phone: "Phone", web_form: "Website", hub: "Client hub", email: "Email", assistant: "AI assistant", manual: "Added by the office" };
/** Stages listed newest first; the rest show the longest waiting first. */
const CLOSED: readonly PipelineStage[] = ["lost", "completed"];
/** Finished stages: only what happened in the range. The open ones list their older cards at the foot. */
const FINISHED: readonly PipelineStage[] = ["won", "lost", "completed"];
const OPEN_STATUSES = ["draft", "sent", "changes_requested", "approved"];
const BRAND_LABEL: Record<Brand, string> = { washing: "Washing", lights: "Lights" };
type BrandFilter = Brand | "all";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const daysOld = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));

/** "Nov 3", with the year when it isn't this one: "Nov 3, 2024". `at` is an instant or a YYYY-MM-DD day. */
export function shortDay(at: string, tz: string, today: string): string {
  const day = at.length > 10 ? localDate(new Date(at), tz) : at;
  const date = new Date(`${day}T12:00:00Z`);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}), timeZone: "UTC" });
}

/** What the foot of an open column says about its cards dated before the range. */
export function olderLabel(stage: PipelineStage, n: number): string {
  if (stage === "quote_sent") return `Old quotes, no answer (${n})`;
  if (stage === "estimate_booked" || stage === "remote_quote") return `Older (${n})`;
  return `Older leads (${n})`;
}

/** How many history cards (or old quotes at a column's foot) a column shows before "Show more". */
const HISTORY_PAGE = 50;
/** Quotes still waiting on the client's answer. */
const WAITING = ["draft", "sent", "changes_requested"];

/** How long ago a past client's last job was: "45 days ago", "1 year ago", "2 years, 3 months ago". */
export function agoText(days: number): string {
  if (days <= 0) return "Today";
  if (days < 365) return days === 1 ? "1 day ago" : `${days} days ago`;
  const years = Math.floor(days / 365);
  const months = Math.floor((days - years * 365) / 30.44);
  const y = years === 1 ? "1 year" : `${years} years`;
  return months ? `${y}, ${months === 1 ? "1 month" : `${months} months`} ago` : `${y} ago`;
}
/** The quotes the board reads, with what a card needs. */
const QUOTE_FIELDS = "id, client_id, number, title, status, brand, total, tax_rate, discount_amount, promo:promo_codes(kind, value), created_at, updated_at, sent_at, approved_at, converted_at, source_id, client:clients(display_name, email, phone, lead_source), options:quote_options!quote_options_quote_fkey(id), option:quote_options!quotes_option_fkey(name, tier), services:quote_line_items(name), request:requests(stage), jobs:jobs!jobs_company_id_quote_id_fkey(status, visits(completed_at, status))";

/**
 * The lost quotes worth reading for a range: a quick filter that keeps every one that might be dated
 * in it (cardDate picks the exact date after), or null for all time. Converted quotes are read whatever
 * their dates: a Job Completed card goes by the day its job was done, which lives on the job's visits,
 * and finishing a job doesn't touch its quote (a quote approved in August whose job was done this week
 * belongs in this week).
 */
export function closedSince(range: Pick<ListRange, "start">): string | null {
  if (!range.start) return null;
  const s = `"${range.start}"`;
  return `updated_at.gte.${s},sent_at.gte.${s},approved_at.gte.${s},converted_at.gte.${s},created_at.gte.${s}`;
}

/** The approved quotes worth reading for a range (approved in it, or with no approval date and sent or started in it), or null for all time. */
export function approvedSince(range: Pick<ListRange, "start">): string | null {
  if (!range.start) return null;
  const s = `"${range.start}"`;
  return `approved_at.gte.${s},and(approved_at.is.null,sent_at.gte.${s}),and(approved_at.is.null,sent_at.is.null,created_at.gte.${s})`;
}

/** When a quote's job was done: its last finished visit. */
const lastDone = (visits: ReadonlyArray<{ completed_at: string | null; status: string }> | undefined) =>
  (visits ?? []).reduce<string | null>((a, v) => (v.status === "completed" && v.completed_at && (!a || v.completed_at > a) ? v.completed_at : a), null);

export function PipelinePage() {
  const { company, profile } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [sending, setSending] = useState<Card | null>(null);
  const [params, setParams] = useSearchParams();
  // Opens on the washing pipeline, as GoHighLevel opens on one pipeline; "all" shows both.
  const brand: BrandFilter = params.get("brand") === "lights" || params.get("brand") === "all" ? (params.get("brand") as BrandFilter) : "washing";
  const setBrand = (b: BrandFilter) => setParams((p) => { const n = new URLSearchParams(p); if (b === "washing") n.delete("brand"); else n.set("brand", b); return n; }, { replace: true });
  // Opens on the last 90 days, remembered per browser and kept in the address (?range=).
  const { range, setRange } = useListRange("pipeline", "90d");
  const tz = company.timezone;
  const today = todayIn(tz);
  const key = ["pipeline", company.id];

  const data = useQuery({
    queryKey: [...key, range.key, range.start],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const quotes = () => db.from("quotes").select(QUOTE_FIELDS).eq("company_id", company.id).eq("is_template", false);
      const approved = approvedSince(range);
      const closed = closedSince(range);
      // Hundreds of open quotes came in from Customer Factor: read a page at a time.
      const [requests, waiting, signed, converted, lost] = await Promise.all([
        everyRow(() => db.from("requests").select("id, number, title, status, stage, brand, source, created_at, updated_at, client:clients(display_name, email, phone, lead_source)").eq("company_id", company.id).in("status", ["new", "assessment_scheduled", "assessment_complete"])),
        // Every one still waiting, however old: the older ones are listed at the column's foot.
        everyRow(() => quotes().in("status", ["draft", "sent", "changes_requested"])),
        everyRow(() => (approved ? quotes().eq("status", "approved").or(approved) : quotes().eq("status", "approved"))),
        everyRow(() => quotes().eq("status", "converted")),
        everyRow(() => (closed ? quotes().eq("status", "lost").or(closed) : quotes().eq("status", "lost"))),
      ]);
      // Quotes that offer options are worth their cheapest option until they're signed.
      // Only the quotes that are sales: CF's estimates from June 1 on are GoHighLevel's deals again.
      const all = (await withOptionLines([...waiting, ...signed, ...converted, ...lost])).filter((x) => countsAsSale(x, tz));
      const cards: Card[] = [];
      for (const x of requests) {
        const stage = requestStage(x);
        if (!stage) continue;
        const date = cardDate({ kind: "request", stage, created_at: x.created_at, updated_at: x.updated_at });
        cards.push({ kind: "request", id: x.id, status: x.status, number: x.number, title: x.title, client: x.client?.display_name ?? "", email: x.client?.email ?? null, phone: x.client?.phone ?? null, value: null, from: false, ...date, options: 0, option: null, stage, brand: requestBrand(x), source: x.client?.lead_source || REQUEST_SOURCE[x.source] || null, history: false, deal: false, clientId: null });
      }
      for (const x of all) {
        const job = x.jobs[0];
        const stage = quoteStage({ status: x.status, requestStage: x.request?.stage, jobStatus: job?.status });
        if (!stage) continue;
        const price = listPrice(x);
        const date = cardDate({ kind: "quote", stage, created_at: x.created_at, updated_at: x.updated_at, sent_at: x.sent_at, approved_at: x.approved_at, converted_at: x.converted_at, source_id: x.source_id, done_at: lastDone(job?.visits) });
        cards.push({ kind: "quote", id: x.id, status: x.status, number: x.number, title: x.title, client: x.client?.display_name ?? "", email: x.client?.email ?? null, phone: x.client?.phone ?? null, value: price.amount, from: price.from, ...date, options: x.options.length, option: x.option, stage, brand: quoteBrand({ brand: x.brand, lines: x.services }), source: x.client?.lead_source || null, history: isImportedQuote(x.source_id), deal: isDealQuote(x.source_id), clientId: x.client_id });
      }
      return { cards };
    },
  });

  // Past clients for Repeat clients and Rebook: about history, so the range doesn't change them.
  const history = useQuery({
    queryKey: [...key, "history"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const db = supabase();
      const [jobs, quotes, requests] = await Promise.all([
        everyRow(() => db.from("jobs").select("id, client_id, title, status, created_at, client:clients(display_name, status), lines:job_line_items(name, quantity, unit_price), visits(completed_at)").eq("company_id", company.id).neq("status", "archived").eq("visits.status", "completed")),
        everyRow(() => db.from("quotes").select("id, client_id, status, source_id, created_at, sent_at, approved_at").eq("company_id", company.id).eq("is_template", false).neq("status", "archived").not("client_id", "is", null)),
        everyRow(() => db.from("requests").select("id, client_id").eq("company_id", company.id).in("status", ["new", "assessment_scheduled", "assessment_complete"])),
      ]);
      const done: DoneJob[] = [];
      // Someone with a lead open or a job under way isn't a client to win back.
      const busy = new Set<string>(requests.map((r) => r.client_id));
      for (const j of jobs) {
        if (!j.client || j.client.status === "archived") continue;
        if (j.status === "active") busy.add(j.client_id);
        // Finished work only: a done job, or the finished visits of one still going.
        if (j.status !== "completed" && j.status !== "requires_invoicing" && !j.visits.length) continue;
        const total = Math.round(j.lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unit_price), 0) * 100) / 100;
        done.push({ clientId: j.client_id, client: j.client.display_name, jobId: j.id, title: j.title, doneOn: doneOn(j, tz), total, services: j.lines.map((l) => l.name) });
      }
      // As on the board: the deals count, CF's estimates from June 1 on (the same sales) don't. A won deal
      // dated after someone's last job keeps them out of Rebook and Repeat until CF's job for it is done.
      const dated: ClientQuote[] = quotes.filter((q) => countsAsSale(q, tz)).map((q) => ({ clientId: q.client_id!, on: localDate(new Date(q.approved_at ?? q.sent_at ?? q.created_at), tz), status: q.status }));
      return { done, quotes: dated, busy };
    },
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ["quotes", company.id] });
    queryClient.invalidateQueries({ queryKey: ["requests", company.id] });
  };
  const move = useMutation({
    mutationFn: async ({ card, to }: { card: Card; to: ColumnKey }): Promise<{ message: string; open?: string; refused?: boolean; tone?: ToastTone }> => {
      if (to === "lost") {
        if (card.kind === "quote") unwrap(await supabase().from("quotes").update({ status: "lost", lost_reason: "Marked lost from the pipeline" }).eq("id", card.id));
        else unwrap(await supabase().from("requests").update({ status: "archived" }).eq("id", card.id));
        return { message: card.kind === "quote" ? `Quote #${card.number} marked lost` : "Request archived", tone: card.kind };
      }
      if (card.kind === "request" && isLeadStage(to)) {
        unwrap(await supabase().from("requests").update({ stage: to }).eq("id", card.id));
        return { message: `Moved to ${PIPELINE_STAGES.find((s) => s.key === to)!.label}`, tone: "request" };
      }
      if (card.kind === "request" && to === "quote_sent") {
        const quote = await api.post<{ id: string }>(`/requests/${card.id}/quote`);
        return { message: "Quote started: add its prices, then send it", open: `/quotes/${quote.id}`, tone: "quote" };
      }
      if (card.kind === "quote" && to === "won") {
        // The quote page's own approval, loaded only once a quote is dropped here.
        const { boardApproval } = await import("../quotes/QuotePage");
        const approval = await boardApproval(queryClient, card.id, { companyId: company.id, name: profile.full_name || "Office", trade: company.trade_preset });
        if (!approval) return { message: PICK_ON_QUOTE, refused: true, open: `/quotes/${card.id}` };
        // Only while it's still waiting: a client who signed meanwhile keeps their own approval.
        const saved = unwrap(
          await supabase().from("quotes").update({ status: "approved", approved_at: new Date().toISOString(), approval: approval as unknown as Json }).eq("id", card.id).in("status", ["sent", "changes_requested"]).select("id"),
        );
        if (!saved.length) return { message: ALREADY_ANSWERED, refused: true, open: `/quotes/${card.id}` };
        return { message: `Quote #${card.number} marked approved`, tone: "quote" };
      }
      throw new Error("That move isn't possible.");
    },
    onSuccess: (r) => {
      const action = r.open ? { action: { label: "Open", onClick: () => navigate(r.open!) } } : undefined;
      if (r.refused) toast.error(r.message, action);
      else toast.success(r.message, { ...action, tone: r.tone });
      refresh();
    },
  });

  const allowed = (card: Card, to: ColumnKey) => {
    if (to === card.stage || card.history) return false;
    if (to === "lost") return card.kind === "request" || OPEN_STATUSES.includes(card.status);
    if (card.kind === "request") return isLeadStage(to) || to === "quote_sent";
    if (card.status === "draft") return to === "quote_sent";
    if (["sent", "changes_requested"].includes(card.status)) return to === "won";
    return false;
  };
  const drop = async (to: ColumnKey) => {
    const card = dragging;
    setDragging(null);
    setOver(null);
    if (!card || !allowed(card, to)) return;
    const refusal = moveRefusal(card, to);
    if (refusal) return void toast.error(refusal, { action: { label: "Open", onClick: () => navigate(`/quotes/${card.id}`) } });
    if (card.kind === "quote" && card.status === "draft" && to === "quote_sent") return setSending(card);
    if (to === "lost" && !(await confirm({ title: card.kind === "quote" ? `Mark quote #${card.number} lost?` : "Archive this request?", body: card.kind === "quote" ? "You can reopen it later from the quote." : "It leaves the pipeline. You can reopen it from the request.", confirmLabel: card.kind === "quote" ? "Mark lost" : "Archive", danger: true }))) return;
    move.mutate({ card, to });
  };
  const zone = (to: ColumnKey) => ({
    onDragOver: (e: DragEvent) => {
      if (dragging && allowed(dragging, to)) {
        e.preventDefault();
        if (over !== to) setOver(to);
      }
    },
    onDragLeave: (e: DragEvent) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && setOver(null),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      drop(to);
    },
    "data-drop": over === to || undefined,
  });

  const ofBrand = (data.data?.cards ?? []).filter((c) => brand === "all" || c.brand === brand);
  // Each column's cards dated in the range, and the open ones dated before it (listed at its foot).
  const columns = new Map<PipelineStage, { shown: Card[]; older: Card[] }>();
  for (const col of PIPELINE_STAGES) {
    const closed = CLOSED.includes(col.key);
    const sorted = ofBrand.filter((c) => c.stage === col.key).sort((a, b) => (closed ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)));
    const split = splitByRange(sorted, (c) => c.at, range);
    columns.set(col.key, { shown: split.shown, older: FINISHED.includes(col.key) ? [] : split.older.reverse() });
  }
  const cards = [...columns.values()].flatMap((c) => c.shown);
  // Still waiting on an answer: an approved quote is already won, so it counts there, not here too.
  const open = cards.filter((c) => c.kind === "quote" && WAITING.includes(c.status));
  const openValue = open.reduce((s, c) => s + (c.value ?? 0), 0);
  const sum = (xs: Card[]) => xs.reduce((s, c) => s + (c.value ?? 0), 0);
  // The header's "won" is the Closed-Won column's total, as GoHighLevel's is; the win rate also counts
  // the quotes whose job is done (Job Completed), which were won too.
  const wonColumn = columns.get("won")!.shown;
  const won = cards.filter((c) => c.stage === "won" || c.stage === "completed");
  const lost = cards.filter((c) => c.status === "lost");
  const winRate = won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : null;
  const past = useMemo(
    () => (history.data ? pastClients({ jobs: history.data.done, quotes: history.data.quotes, busy: history.data.busy, today, brand }) : null),
    [history.data, today, brand],
  );
  const boardRef = useRef<HTMLDivElement>(null);
  const scroll = useSidewaysScroll(boardRef, !data.isPending);
  const [openOlder, setOpenOlder] = useState<PipelineStage | null>(null);
  const [olderShown, setOlderShown] = useState(HISTORY_PAGE);
  const [historyShown, setHistoryShown] = useState<Record<string, number>>({});

  return (
    <>
      <BackLink to="/quotes">Quotes</BackLink>
      <PageHeader title="Sales board" />
      <div className="ghl-toolbar">
        <select className="select ghl-pipeline" aria-label="Pipeline" value={brand} onChange={(e) => setBrand(e.target.value as BrandFilter)}>
          <option value="washing">{PIPELINE_NAME.washing}</option>
          <option value="lights">{PIPELINE_NAME.lights}</option>
          <option value="all">All pipelines</option>
        </select>
        <DateRangeSelect range={range} onChange={setRange} />
        {data.data && <span className="ghl-count">{plural(cards.length, "opportunity").replace("opportunitys", "opportunities")}</span>}
        <span className="grow" />
        {data.data && <span className="muted small">{range.label}: open {formatMoney(openValue)} · won {formatMoney(sum(wonColumn))} · win rate {winRate === null ? "—" : `${winRate}%`}</span>}
      </div>
      {data.error && <div className="card"><ErrorState error={data.error} onRetry={() => data.refetch()} /></div>}
      {data.isPending ? (
        <Loading><div className="board">{PIPELINE_STAGES.map((c) => <div key={c.key} className="board-col"><Skeleton width="60%" height={14} />{[0, 1].map((i) => <Skeleton key={i} height={70} radius={8} />)}</div>)}</div></Loading>
      ) : (
        <div className={`ghl-board-wrap${data.isPlaceholderData ? " is-stale" : ""}`}>
          <button type="button" className="ghl-board-nav" data-side="start" aria-label="Scroll the board left one column" disabled={scroll.atStart} onClick={() => scroll.step(-1)}><Icon name="chevronLeft" size={18} /></button>
          <button type="button" className="ghl-board-nav" data-side="end" aria-label="Scroll the board right one column" disabled={scroll.atEnd} onClick={() => scroll.step(1)}><Icon name="chevronRight" size={18} /></button>
          <div className="board ghl-board" ref={boardRef} tabIndex={0} role="region" aria-label="Sales board (scrolls sideways)">
            {PIPELINE_STAGES.flatMap((col) => {
              const { shown: items, older } = columns.get(col.key)!;
              const closed = CLOSED.includes(col.key);
              const total = items.reduce((s, c) => s + (c.value ?? 0), 0);
              const section = (
                <section key={col.key} className="board-col ghl-col" style={{ ["--stage" as string]: STAGE_COLOR[col.key] }} aria-label={col.label} {...zone(col.key)}>
                  <div className="ghl-col-head">
                    <strong className="ellipsis">{col.label}</strong>
                    <span>{plural(items.length, "opportunity").replace("opportunitys", "opportunities")} <strong>{formatMoney(total)}</strong></span>
                  </div>
                  {items.map((c) => {
                    const age = daysOld(c.at);
                    const stale = !closed && c.status !== "approved" && c.status !== "converted";
                    return (
                      <Link
                        key={c.id}
                        to={cardLink(c)}
                        className="deal ghl-card"
                        data-won={c.status === "approved" || c.status === "converted" || undefined}
                        draggable={!c.history}
                        title={c.history ? (c.deal ? "A GoHighLevel deal: change it in GoHighLevel" : "Customer Factor history: change it in Customer Factor") : undefined}
                        data-dragging={dragging?.id === c.id || undefined}
                        data-stale={(stale && age >= 7) || undefined}
                        onDragStart={(e) => {
                          if (c.history) return void e.preventDefault();
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", c.id);
                          setDragging(c);
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setOver(null);
                        }}
                      >
                        <span className="ghl-card-top">
                          <strong className="ellipsis">{c.client || c.title}</strong>
                          {(c.status === "approved" || c.status === "converted") && <span className="ghl-won">WON</span>}
                          {c.status === "lost" && <span className="ghl-lost">LOST</span>}
                        </span>
                        <span className="ghl-field"><span>Title:</span><span className="ellipsis">{c.title}</span></span>
                        <span className="ghl-field"><span>Source:</span><span className="ellipsis">{c.source ?? "—"}</span></span>
                        <span className="ghl-field"><span>Value:</span><span>{c.value != null ? (c.from ? `From ${formatMoney(c.value)}` : formatMoney(c.value)) : formatMoney(0)}{c.options > 0 && <span className="muted"> · {optionsNote(c.status, c.options, c.option)}</span>}</span></span>
                        <span className="ghl-card-foot">
                          <span className="ghl-icons" aria-hidden="true"><Icon name="phone" size={13} /><Icon name="messages" size={13} /><Icon name="mail" size={13} /><Icon name="note" size={13} /></span>
                          <span className="small">
                            {c.status === "changes_requested" ? <span className="text-danger strong">{statusText("quote", c.status)}</span> : c.kind === "request" ? "Lead" : c.deal ? "GoHighLevel" : `#${c.number}`}
                            {c.status === "draft" && " · Draft"}
                            {brand === "all" && ` · ${BRAND_LABEL[c.brand]}`}
                            {" · "}<span title={age === 0 ? "Today" : `${age} days ago`} style={!stale ? undefined : age >= 14 ? { color: "var(--danger)", fontWeight: 600 } : age >= 7 ? { color: "var(--warning)", fontWeight: 600 } : undefined}>{c.word} {shortDay(c.at, tz, today)}</span>
                          </span>
                        </span>
                      </Link>
                    );
                  })}
                  {items.length === 0 && <span className="muted small" style={{ padding: "4px 2px" }}>{older.length ? "Nothing in this date range" : "Nothing here"}</span>}
                  {older.length > 0 && (
                    <div className="board-older">
                      <button type="button" className="btn btn-ghost btn-sm" aria-expanded={openOlder === col.key} onClick={() => { setOpenOlder((o) => (o === col.key ? null : col.key)); setOlderShown(HISTORY_PAGE); }}>
                        <Icon name={openOlder === col.key ? "chevronUp" : "chevronDown"} size={14} />{olderLabel(col.key, older.length)}
                      </button>
                      {openOlder === col.key && (
                        <ul className="board-older-list">
                          {older.slice(0, olderShown).map((c) => (
                            <li key={c.id}>
                              <Link to={cardLink(c)}>
                                <strong className="ellipsis">{c.client || c.title}</strong>
                                <span className="muted small">{c.value != null ? `${c.from ? "From " : ""}${formatMoney(c.value)} · ` : ""}{c.word} {shortDay(c.at, tz, today)}</span>
                              </Link>
                            </li>
                          ))}
                          {older.length > olderShown && (
                            <li><button type="button" className="btn btn-ghost btn-sm" onClick={() => setOlderShown((n) => n + HISTORY_PAGE)}>Show {Math.min(HISTORY_PAGE, older.length - olderShown)} more (of {older.length - olderShown})</button></li>
                          )}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
              );
              if (col.key !== "won") return [section];
              // Read-only history columns right after Closed-Won: not places to drop a card.
              return [
                section,
                <HistoryColumn key="repeat" title="Repeat clients" color="#e3d9f5" rows={past?.repeat} loading={history.isPending} failed={Boolean(history.error)} shown={historyShown.repeat ?? HISTORY_PAGE} onMore={() => setHistoryShown((h) => ({ ...h, repeat: (h.repeat ?? HISTORY_PAGE) + HISTORY_PAGE }))} tz={tz} today={today} empty="No repeat clients with nothing open right now" />,
                <HistoryColumn key="rebook" title="Rebook" color="#f6e7c1" rows={past?.rebook} loading={history.isPending} failed={Boolean(history.error)} shown={historyShown.rebook ?? HISTORY_PAGE} onMore={() => setHistoryShown((h) => ({ ...h, rebook: (h.rebook ?? HISTORY_PAGE) + HISTORY_PAGE }))} tz={tz} today={today} rebook empty="Nobody due: no one whose last job was 1 to 3 years ago without something booked or quoted since" />,
              ];
            })}
          </div>
        </div>
      )}
      {dragging && allowed(dragging, "lost") && (
        <div className="card row" style={{ justifyContent: "center", padding: 16, borderStyle: "dashed", borderColor: over === "lost" ? "var(--danger)" : undefined, background: over === "lost" ? "var(--danger-tint)" : undefined, color: "var(--danger)", fontWeight: 600, position: "sticky", bottom: 16, transition: "background 150ms" }} {...zone("lost")}>
          <Icon name="x" size={16} />Drop here for Closed-Lost ({dragging.kind === "quote" ? "marks the quote lost" : "archives the lead"})
        </div>
      )}
      {sending && <SendDialog kind="quote" id={sending.id} number={sending.number} email={sending.email} phone={sending.phone} onClose={() => setSending(null)} onSent={refresh} />}
    </>
  );
}

/**
 * Repeat clients or Rebook: past clients (core salesDates.ts pastClients), newest last job first,
 * each opening the client. Read-only: cards can't be dropped here or dragged from here.
 */
function HistoryColumn({ title, color, rows, loading, failed, shown, onMore, tz, today, rebook, empty }: { title: string; color: string; rows: PastClient[] | undefined; loading: boolean; failed: boolean; shown: number; onMore: () => void; tz: string; today: string; rebook?: boolean; empty: string }) {
  const list = rows ?? [];
  return (
    <section className="board-col ghl-col ghl-history" style={{ ["--stage" as string]: color }} aria-label={title}>
      <div className="ghl-col-head">
        <strong className="ellipsis">{title}</strong>
        <span>{rows ? plural(list.length, "client") : "…"}{rebook ? " · last job 1–3 years ago" : " · work in 2+ years"}</span>
      </div>
      {loading && [0, 1].map((i) => <Skeleton key={i} height={70} radius={8} />)}
      {failed && !rows && <span className="muted small" style={{ padding: "4px 2px" }}>Couldn't load past clients. Reload the page to try again.</span>}
      {list.slice(0, shown).map((c) => (
        <Link key={c.clientId} to={`/clients/${c.clientId}`} className="deal ghl-card ghl-history-card" draggable={false}>
          <span className="ghl-card-top">
            <strong className="ellipsis">{c.client}</strong>
            {rebook && c.years.length >= 2 && <span className="ghl-repeat">REPEAT</span>}
          </span>
          <span className="ghl-field"><span>Last job:</span><span>{shortDay(c.lastOn, tz, today)} · {formatMoney(c.last.total)}</span></span>
          <span className="ghl-field"><span>Services:</span><span className="ellipsis">{c.last.services.length ? c.last.services.join(", ") : c.last.title}</span></span>
          <span className="ghl-card-foot">
            <span className="small">{c.years.length >= 2 ? `Jobs in ${c.years.join(", ")}` : plural(c.jobs, "job")}</span>
            <span className="small">{agoText(c.days)}</span>
          </span>
        </Link>
      ))}
      {rows && list.length === 0 && <span className="muted small" style={{ padding: "4px 2px" }}>{empty}</span>}
      {list.length > shown && <button type="button" className="btn btn-ghost btn-sm" onClick={onMore}>Show {Math.min(HISTORY_PAGE, list.length - shown)} more (of {list.length - shown})</button>}
    </section>
  );
}

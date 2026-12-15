/**
 * The owner's and office's home page: the "daily glance". Will wakes up, looks for 30 seconds, and
 * knows what's going on. Top to bottom (each card can be moved or hidden with Customize, saved for
 * each person in home_layouts):
 *   1. Good morning, the date, the brand switch (Both, Christmas Lights, Pressure Washing: it filters
 *      everything below and is remembered per person) and Customize.
 *   2. Today: new leads, leads nobody has contacted yet (red once anyone has waited over 15 minutes),
 *      estimates to send, jobs today, money collected today and money owed. Each opens its list.
 *      (No missed-calls cell: the app doesn't keep Quo's calls, only its texts.)
 *   2a. Accepted: quotes clients said yes to that still need the office, newest first, each with
 *      Convert to job (not a job yet) or Schedule (a job with no visit booked), when it was accepted
 *      and whether the deposit is in (AcceptedCard). The approved estimates brought in from Customer
 *      Factor are history and stay off it. Added Dec 2026 for Will: "an accepted section on the home
 *      screen". With it showing, Needs attention doesn't repeat "approved: convert to a job".
 *   3. Today's schedule, a column per crew, and the estimate appointments from Google Calendar.
 *   4. Sales numbers: sold this month against the month's goal, close rate, average ticket and cost
 *      per customer, each against the same days before.
 *   5. This month, a card per brand: a ring of sold against the goal (the pencil changes the goal).
 *   6. Revenue per crew-hour: this week's $ per clocked crew-hour on finished jobs, a day at a time,
 *      against last week (CrewHoursCard.tsx).
 *   7. Weekly reviews: this week's reviews, 8 weeks of them, who earned each and the week's bonus,
 *      and Log a review (ReviewsCard.tsx).
 *   8. Follow-ups: quotes sent with no answer, 3, 7 or 30+ days on.
 *   9. Money owed: unpaid invoices and deposits, most overdue first.
 *  10. Needs attention, only when there's something (autopay, equipment, visit changes, approvals).
 * No weather anywhere, on purpose. The sums are core homeDashboard.ts's; the reads are ./data.ts.
 * Money cards (the sales tiles, This month, Collected today, Money owed, revenue per crew-hour) are
 * the owner's and admins' only, with those areas; the reviews card is the whole office's (data.ts
 * glanceAccess).
 */
import {
  acceptedQuotes,
  acceptedWhen,
  averageTicket,
  BRAND_CHOICES,
  bookedValue,
  change,
  closeRate,
  costPerCustomer,
  crewsOut,
  dayCounts,
  estimatesToSend,
  FOLLOW_UP_RANGES,
  followUps,
  followUpSince,
  goalFor,
  groupSchedule,
  HOME_CARDS,
  inBrand,
  leadsOn,
  moneyOwed,
  monthPace,
  moveCard,
  neverPriced,
  newCustomers,
  notContacted,
  readLayout,
  saleQuotes,
  sold,
  spendFor,
  toggleCard,
  tomorrowCounts,
  visitState,
  waitText,
  windows,
  type BrandChoice,
  type CalendarItem,
  type DepositState,
  type FollowUpRange,
  type HomeCard,
  type HomeLayout,
  type ScheduleGroup,
  type ScheduleVisit,
  type VisitState,
  visitKind,
} from "@crewtavo/core/homeDashboard";
import type { Brand } from "@crewtavo/core/pipeline";
import { reviewBonus } from "@crewtavo/core/reviewCredits";
import { addDays } from "@crewtavo/core/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon, type IconName } from "@/components/ui/Icon";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api, supabase } from "@/lib/api";
import { formatMoney, formatMoneyCompact, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { groupByEquipment, managesEquipment, nextUp, useEquipmentDue, usePaperwork } from "../../equipment/equipmentData";
import { askedFor, changeLink, usePendingChanges } from "../../schedule/changeRequests";
import { SetupCard } from "../SetupCard";
import type { Dashboard } from "../types";
import {
  DEFAULT_PREFS,
  glanceAccess,
  homeKey,
  loadAccepted,
  loadCrewHours,
  loadMoney,
  loadHistory,
  loadReviews,
  loadPrefs,
  loadSales,
  loadSchedule,
  loadTargets,
  resetPrefs,
  saveGoal,
  savePrefs,
  type GlanceAccess,
  type HistoryData,
  type AcceptedData,
  type HomePrefs,
  type MoneyData,
  type PrefsDb,
  type SalesData,
  type ScheduleData,
  type TargetsData,
} from "./data";
import { CrewHoursCard } from "./CrewHoursCard";
import styles from "./Glance.module.css";
import { ReviewsCard, reviewsKey } from "./ReviewsCard";

/** "Good morning" before noon, "Good afternoon" until 5, then "Good evening", in the company's zone. */
export function greeting(timeZone: string, now = new Date()) {
  const h = Number(now.toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone }));
  return h < 12 || h === 24 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

const BRAND_NAME: Record<Brand, string> = { washing: "Pressure Washing", lights: "Christmas Lights" };
const BRAND_SHORT: Record<Brand, string> = { washing: "Washing", lights: "Lights" };
const STATE_TEXT: Record<VisitState, string> = { scheduled: "Scheduled", on_the_way: "On the way", started: "Started", done: "Done", late: "Late" };
/** Which cards each person may see: a card with nothing they're allowed to see isn't offered. */
const CARD_ACCESS: Record<HomeCard, (a: GlanceAccess) => boolean> = {
  today: () => true,
  accepted: (a) => a.sales,
  schedule: () => true,
  kpis: (a) => a.numbers,
  month: (a) => a.numbers,
  crewhours: (a) => a.crewHours,
  reviews: (a) => a.reviews,
  followups: (a) => a.sales,
  owed: (a) => a.money,
  attention: () => true,
};
/**
 * How wide each card is on a computer: Follow-ups and Money owed share a row (7 and 5 of the 12
 * columns) only when they're next to each other in the person's order; otherwise each is full width,
 * so there's never a hole beside one and the page is always in the order Customize shows.
 */
export function cardSpan(shown: readonly HomeCard[], card: HomeCard): 12 | 7 | 5 {
  const i = shown.indexOf(card);
  const pair = (a: HomeCard, b: HomeCard) => (shown[i + 1] === b && card === a) || (shown[i - 1] === a && card === b);
  if (pair("followups", "owed")) return card === "followups" ? 7 : 5;
  if (pair("owed", "followups")) return card === "owed" ? 5 : 7;
  return 12;
}
const SPAN_CLASS = { 12: styles.span12, 7: styles.span7, 5: styles.span5 } as const;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = (share: number | null) => (share === null ? "–" : `${Math.round(share * 100)}%`);

export function GlancePage() {
  const session = useSession();
  const queryClient = useQueryClient();
  const { company, userId } = session;
  const tz = company.timezone;
  const today = todayIn(tz);
  const access = glanceAccess(session);
  useDocumentTitle("Home");

  const prefs = useQuery({ queryKey: homeKey(company.id, "layout", ""), queryFn: () => loadPrefs(company.id, userId), staleTime: Infinity, meta: { silent: true } });
  // Until this person's saved layout has loaded, nothing is saved over it: the brand switch still
  // works, but only on this screen (if the read failed, until the page is opened again).
  const ready = prefs.isSuccess;
  const [localBrand, setLocalBrand] = useState<BrandChoice | null>(null);
  const saved = prefs.data ?? DEFAULT_PREFS;
  const current: HomePrefs = ready ? saved : { ...saved, brand: localBrand ?? saved.brand };
  const [customizing, setCustomizing] = useState(false);
  const db = supabase() as unknown as PrefsDb;
  const savePrefsNow = useMutation({
    mutationFn: (next: HomePrefs) => savePrefs(db, company.id, userId, next),
    onMutate: (next) => {
      queryClient.setQueryData<HomePrefs>(homeKey(company.id, "layout", ""), next);
    },
    onError: () => toast.error("Couldn't save your home page layout. It's back to how it was."),
    onSettled: () => queryClient.invalidateQueries({ queryKey: homeKey(company.id, "layout", "") }),
  });
  const reset = useMutation({
    mutationFn: () => resetPrefs(db, company.id, userId, current.brand),
    onMutate: () => {
      queryClient.setQueryData<HomePrefs>(homeKey(company.id, "layout", ""), { ...current, layout: readLayout({}) });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: homeKey(company.id, "layout", "") }),
  });
  const setBrand = (brand: BrandChoice) => (ready ? savePrefsNow.mutate({ ...current, brand }) : setLocalBrand(brand));
  const setLayout = (layout: HomeLayout) => {
    if (ready) savePrefsNow.mutate({ ...current, layout });
  };

  const schedule = useQuery({ queryKey: homeKey(company.id, "schedule", today), queryFn: () => loadSchedule(company.id, tz, today, true), refetchInterval: 60_000 });
  const sales = useQuery({ queryKey: homeKey(company.id, "sales", today), queryFn: () => loadSales(company.id, tz, today), enabled: access.sales, refetchInterval: 120_000 });
  const money = useQuery({ queryKey: homeKey(company.id, "money", today), queryFn: () => loadMoney(company.id, tz, today), enabled: access.money, refetchInterval: 120_000 });
  const targets = useQuery({ queryKey: homeKey(company.id, "targets", today), queryFn: () => loadTargets(company.id, today), enabled: access.numbers });
  const crewHours = useQuery({ queryKey: homeKey(company.id, "crewhours", today), queryFn: () => loadCrewHours(company.id, tz, today), enabled: access.crewHours, refetchInterval: 300_000 });
  const reviews = useQuery({ queryKey: reviewsKey(company.id, today), queryFn: () => loadReviews(company.id, today), enabled: access.reviews, refetchInterval: 300_000 });
  const accepted = useQuery({ queryKey: homeKey(company.id, "accepted", today), queryFn: () => loadAccepted(company.id), enabled: access.sales, refetchInterval: 60_000 });
  const history = useQuery({ queryKey: homeKey(company.id, "history", today), queryFn: () => loadHistory(company.id, tz, today), enabled: access.numbers, staleTime: 10 * 60_000, meta: { silent: true } });

  const brand = current.brand;
  const shown = current.layout.order.filter((k) => CARD_ACCESS[k](access) && !current.layout.hidden.includes(k));
  const firstName = session.profile.full_name.split(" ")[0] || "there";
  const date = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz });

  const cards: Record<HomeCard, ReactNode> = {
    today: <TodayStrip key="today" brand={brand} today={today} tz={tz} access={access} schedule={schedule.data} sales={sales.data} money={money.data} />,
    accepted: <AcceptedCard key="accepted" brand={brand} today={today} tz={tz} data={accepted.data} pending={accepted.isPending} error={accepted.error} retry={() => accepted.refetch()} />,
    schedule: <ScheduleCard key="schedule" brand={brand} today={today} tz={tz} data={schedule.data} pending={schedule.isPending} error={schedule.error} retry={() => schedule.refetch()} canConnect={access.connectCalendars} />,
    kpis: <KpiTiles key="kpis" brand={brand} today={today} tz={tz} sales={sales.data} targets={targets.data} history={history.data} pending={sales.isPending} error={sales.error} retry={() => sales.refetch()} />,
    month: <MonthCards key="month" brand={brand} today={today} tz={tz} sales={sales.data} targets={targets.data} schedule={schedule.data} rebook={history.data?.rebook} canEdit={access.editTargets} companyId={company.id} error={sales.error} retry={() => sales.refetch()} />,
    crewhours: <CrewHoursCard key="crewhours" brand={brand} today={today} tz={tz} data={crewHours.data} pending={crewHours.isPending} error={crewHours.error} retry={() => crewHours.refetch()} />,
    // Reviews are the business's, not a brand's: the brand switch doesn't change this card.
    reviews: <ReviewsCard key="reviews" today={today} tz={tz} data={reviews.data} pending={reviews.isPending} error={reviews.error} retry={() => reviews.refetch()} bonus={reviewBonus(company.settings)} canLog={access.logReviews} companyId={company.id} />,
    followups: <FollowUps key="followups" brand={brand} today={today} tz={tz} sales={sales.data} pending={sales.isPending} error={sales.error} span={cardSpan(shown, "followups")} />,
    owed: <MoneyOwed key="owed" brand={brand} today={today} money={money.data} pending={money.isPending} error={money.error} span={cardSpan(shown, "owed")} />,
    attention: <Attention key="attention" money={access.money} accepted={shown.includes("accepted")} />,
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <div className={styles.date}>{date}</div>
          <h1 className={styles.hello}>{greeting(tz)}, {firstName}</h1>
        </div>
        <div className={styles.controls}>
          <BrandSwitch value={brand} onChange={setBrand} />
          <button type="button" className="btn btn-sm" disabled={!ready} title={ready ? undefined : prefs.isError ? "Couldn't load your saved layout" : "Loading your layout…"} onClick={() => setCustomizing(true)}><Icon name="layers" size={15} />Customize</button>
          <Link className="btn btn-sm" to="/requests?new=1"><Icon name="requests" size={15} />New request</Link>
          <Link className="btn btn-sm btn-primary" to="/quotes?new=1"><Icon name="plus" size={15} />New quote</Link>
        </div>
      </header>
      <div className={styles.grid}>{shown.map((k) => cards[k])}</div>
      <SetupCard />
      <Dialog open={customizing} onClose={() => setCustomizing(false)} title="Customize your home page" description="Use the arrows to put the cards in the order you want (on a computer you can also drag them). Untick a card to hide it. Only you see your layout.">
        <CustomizeList layout={current.layout} access={access} onChange={setLayout} />
        <div className="row-between" style={{ marginTop: 16 }}>
          <Button variant="ghost" disabled={!ready} onClick={() => reset.mutate()}>Reset layout</Button>
          <Button variant="primary" onClick={() => setCustomizing(false)}>Done</Button>
        </div>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------ Header */

export function BrandSwitch({ value, onChange }: { value: BrandChoice; onChange: (b: BrandChoice) => void }) {
  return (
    <div className={styles.pills} role="group" aria-label="Brand">
      {BRAND_CHOICES.map((b) => (
        <button key={b.key} type="button" aria-pressed={value === b.key} onClick={() => onChange(b.key)}>
          <span className={`${styles.dot} ${b.key === "lights" ? styles.dotRed : b.key === "washing" ? styles.dotBlue : styles.dotBoth}`} aria-hidden="true" />
          <span className={styles.full}>{b.label}</span>
          {/* On a phone the switch says just "Lights" and "Washing", so it fits on one line. */}
          <span className={styles.short} aria-hidden="true">{b.key === "lights" ? "Lights" : b.key === "washing" ? "Washing" : "Both"}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The cards in the person's order, each with a handle to drag, arrows to move it, and a box to
 * show or hide it. Cards they can't see (no access) aren't listed.
 */
export function CustomizeList({ layout, access, onChange }: { layout: HomeLayout; access: GlanceAccess; onChange: (l: HomeLayout) => void }) {
  const [dragging, setDragging] = useState<HomeCard | null>(null);
  const [over, setOver] = useState<HomeCard | null>(null);
  const cards = layout.order.filter((k) => CARD_ACCESS[k](access));
  const label = (k: HomeCard) => HOME_CARDS.find((c) => c.key === k)!.label;
  const moveTo = (k: HomeCard, target: HomeCard) => onChange(moveCard(layout, k, layout.order.indexOf(target)));
  return (
    <ol className={styles.custom} aria-label="Home page cards" style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {cards.map((k, i) => (
        <li
          key={k}
          className={styles.customRow}
          draggable
          data-dragging={dragging === k || undefined}
          data-over={over === k && dragging !== k ? "" : undefined}
          onDragStart={(e) => {
            // Firefox only starts a drag that carries something.
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", k);
            setDragging(k);
          }}
          onDragEnd={() => { setDragging(null); setOver(null); }}
          onDragOver={(e) => { e.preventDefault(); setOver(k); }}
          onDrop={(e) => { e.preventDefault(); if (dragging && dragging !== k) moveTo(dragging, k); setDragging(null); setOver(null); }}
        >
          <span className={styles.grip} aria-hidden="true"><Icon name="grip" size={16} /></span>
          <label>
            <input type="checkbox" checked={!layout.hidden.includes(k)} onChange={() => onChange(toggleCard(layout, k))} />
            {label(k)}
          </label>
          <span className={styles.arrows}>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Move ${label(k)} up`} disabled={i === 0} onClick={() => moveTo(k, cards[i - 1]!)}><Icon name="chevronUp" size={15} /></button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Move ${label(k)} down`} disabled={i === cards.length - 1} onClick={() => moveTo(k, cards[i + 1]!)}><Icon name="chevronDown" size={15} /></button>
          </span>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------ Today strip */

interface Cell { key: string; label: string; value: string; sub?: string; tone?: "red" | "amber"; to: string }

export function TodayStrip({ brand, today, tz, access, schedule, sales, money }: { brand: BrandChoice; today: string; tz: string; access: GlanceAccess; schedule?: ScheduleData; sales?: SalesData; money?: MoneyData }) {
  const now = new Date();
  const cells: Cell[] = [];
  if (access.sales) {
    if (sales) {
      const waiting = notContacted(sales.leads, sales.contacts, now, brand);
      const drafts = saleQuotes(sales.quotes, tz).filter((q) => q.draft && !q.sourceId && inBrand(q.brand, brand)).length;
      const toSend = estimatesToSend(sales.leads, drafts, brand);
      cells.push(
        { key: "leads", label: "New leads today", value: String(leadsOn(sales.newToday, today, tz, brand)), to: "/requests" },
        { key: "contact", label: "Not contacted", value: String(waiting.count), sub: waiting.longestMin !== null ? `Longest wait ${waitText(waiting.longestMin)}` : "Everyone reached", tone: waiting.late ? "red" : waiting.count ? "amber" : undefined, to: "/pipeline?brand=all" },
        { key: "send", label: "Estimates to send", value: String(toSend), tone: toSend ? "amber" : undefined, to: "/quotes" },
      );
    } else cells.push({ key: "leads", label: "New leads today", value: "…", to: "/requests" });
  }
  const groups = schedule ? groupSchedule(schedule.visits, schedule.events, today, brand) : [];
  // Jobs only: estimate visits, tasks (a shop day) and team events aren't jobs.
  const jobs = schedule ? dayCounts(schedule.visits, [], today, brand).jobs : 0;
  const out = crewsOut(groups, now);
  cells.push({ key: "jobs", label: "Jobs today", value: schedule ? String(jobs) : "…", sub: schedule ? (jobs ? `${plural(out, "crew")} out` : "Nothing booked") : undefined, to: `/schedule?date=${today}` });
  if (access.money) {
    const collected = (money?.payments ?? []).filter((p) => inBrand(p.brand, brand)).reduce((s, p) => s + p.amount, 0);
    const owed = money ? moneyOwed(money.invoices, today, brand) : null;
    cells.push(
      { key: "collected", label: "Collected today", value: money ? formatMoneyCompact(collected) : "…", to: "/invoices" },
      {
        key: "owed",
        label: "Money owed",
        value: owed ? formatMoneyCompact(owed.total) : "…",
        sub: owed ? (owed.pastDue.count ? `${plural(owed.pastDue.count, "invoice")} past due` : `${plural(owed.count, "invoice")}, none late`) : undefined,
        tone: owed?.pastDue.count ? "red" : undefined,
        to: "/invoices",
      },
    );
  }
  return (
    <section className={styles.span12} aria-label="Today">
      <div className={styles.strip}>
        {cells.map((c) => (
          <Link key={c.key} to={c.to} className={styles.cell} data-tone={c.tone}>
            <span className={styles.cellLabel}>{c.label}</span>
            <span className={styles.cellValue}>{c.value}</span>
            {c.sub && <span className={styles.cellSub}>{c.sub}</span>}
          </Link>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ Accepted */

const DEPOSIT_TEXT: Record<DepositState, string | null> = { paid: "Deposit paid", part: "Deposit part paid", unpaid: "Deposit not paid", none: null };

/**
 * Quotes clients have accepted that still need the office (core acceptedQuotes): the client, the
 * quote, what it's worth, when they said yes, the deposit, and the next step's button. The name opens
 * the quote; Convert to job opens it too (its Convert to job button is there), Schedule opens the job
 * (Add visit is there). On a phone the button drops under the words.
 */
export function AcceptedCard({ brand, today, tz, data, pending, error, retry }: { brand: BrandChoice; today: string; tz: string; data?: AcceptedData; pending?: boolean; error?: unknown; retry?: () => void }) {
  const a = data ? acceptedQuotes(data, brand) : null;
  return (
    <section className={`${styles.card} ${styles.span12}`} aria-labelledby="glance-accepted">
      <div className={styles.cardHead}>
        <h2 id="glance-accepted" className={styles.cardTitle}><Icon name="thumbsUp" size={16} />Accepted{a && a.count > 0 && <span className="badge">{a.count}</span>}</h2>
      </div>
      {pending && !a && <Skeleton height={96} radius={12} />}
      {Boolean(error) && !a && <ErrorState compact error={error} title="Couldn't load the accepted quotes" onRetry={retry} />}
      {a && (a.rows.length === 0 ? (
        <div className={styles.muted}>No accepted quotes waiting.</div>
      ) : (
        <div className={styles.list}>
          {a.rows.map((q) => {
            const deposit = DEPOSIT_TEXT[q.deposit];
            return (
              <div key={q.id} className={`${styles.item} ${styles.acceptedItem}`}>
                <Link className={styles.itemMain} to={`/quotes/${q.id}`}>
                  <span className={styles.itemTitle}>{q.client || "No name"}<span className={styles.brandChip} data-brand={q.brand}>{BRAND_SHORT[q.brand]}</span></span>
                  <span className={styles.itemSub}>{[q.number ? `Quote #${q.number}` : null, q.title].filter(Boolean).join(" · ")}</span>
                  <span className={styles.itemSub}>
                    {acceptedWhen(q.acceptedAt, today, tz)}
                    {deposit && <> · <span className={styles.deposit} data-deposit={q.deposit}>{deposit}</span></>}
                    {q.next === "schedule" && q.job ? ` · Job${q.job.number ? ` #${q.job.number}` : ""} not scheduled` : ""}
                  </span>
                </Link>
                <span className={`${styles.itemRight} ${styles.acceptedRight}`}>
                  <span className={styles.amount}>{formatMoney(q.value)}</span>
                  {q.next === "convert" || !q.job ? (
                    <Link className="btn btn-sm btn-primary" to={`/quotes/${q.id}`}><Icon name="job" size={15} />Convert to job</Link>
                  ) : (
                    <Link className="btn btn-sm btn-primary" to={`/jobs/${q.job.id}`}><Icon name="calendar" size={15} />Schedule</Link>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ))}
      {a && a.count > 0 && (
        <div className={styles.cardFoot}>
          <span>{plural(a.count, "accepted quote")}, {formatMoney(a.value)}</span>
          <span>To convert {a.toConvert} · To schedule {a.toSchedule}</span>
          {a.count > a.rows.length && <span>Showing the newest {a.rows.length}</span>}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------ Schedule */

export function ScheduleCard({ brand, today, tz, data, pending, error, retry, canConnect = false }: { brand: BrandChoice; today: string; tz: string; data?: ScheduleData; pending?: boolean; error?: unknown; retry?: () => void; canConnect?: boolean }) {
  const navigate = useNavigate();
  const now = new Date();
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const span = (from: string | null, to: string | null) => (from ? (to ? `${time(from)} – ${time(to)}` : time(from)) : "Anytime");
  const groups = data ? groupSchedule(data.visits, data.events, today, brand) : [];
  const tomorrow = data ? tomorrowCounts(data.visits, data.events, addDays(today, 1), brand) : null;
  return (
    <section className={`${styles.card} ${styles.span12}`} aria-labelledby="glance-schedule">
      <div className={styles.cardHead}>
        <h2 id="glance-schedule" className={styles.cardTitle}><Icon name="calendar" size={17} />Today's schedule</h2>
        <Link className={styles.link} to={`/schedule?date=${today}`}>Open the schedule</Link>
      </div>
      {pending && !data && <Skeleton height={90} radius={12} />}
      {Boolean(error) && <ErrorState compact error={error} onRetry={retry} title="Couldn't load today's schedule" />}
      {data && (groups.length === 0 ? (
        <div className={styles.muted}>Nothing on the schedule today.</div>
      ) : (
        <div className={styles.lanes}>
          {groups.map((g) => (
            <Lane key={g.key} group={g}>
              {g.visits.map((v) => {
                const state = visitState(v, now);
                return (
                  <button key={v.id} type="button" className={styles.row} onClick={() => navigate(`/schedule?date=${v.day}&visit=${v.id}`)}>
                    <span className={styles.stripe} style={{ background: g.color || (v.brand === "lights" ? "var(--glance-red)" : "var(--glance-blue)") }} aria-hidden="true" />
                    <span className={styles.rowMain}>
                      <span className={styles.rowTime}>{span(v.startsAt, v.endsAt)}</span>
                      <span className={styles.rowTitle}>{KIND_TEXT[visitKind(v)] ? `${KIND_TEXT[visitKind(v)]}: ` : ""}{v.client ? `${v.client} · ${v.title}` : v.title}</span>
                      <span className={styles.rowSub}>{peopleLine(v)}</span>
                    </span>
                    <span className={styles.state} data-state={state}>{STATE_TEXT[state]}</span>
                  </button>
                );
              })}
              {g.events.map((e) => <EventRow key={e.id} event={e} span={e.allDay ? "All day" : span(e.startsAt, e.endsAt)} estimate={g.kind === "calendar"} />)}
            </Lane>
          ))}
        </div>
      ))}
      {data && (
        <div className={styles.cardFoot}>
          <span>{tomorrow ? `Tomorrow: ${plural(tomorrow.jobs, "job")}, ${plural(tomorrow.estimates, "estimate")}` : ""}</span>
          {!data.calendarConnected && (canConnect ? <Link className={styles.link} to="/settings?tab=calendars">Connect Google Calendar for estimate appointments</Link> : <span>No Google Calendar connected for estimates</span>)}
        </div>
      )}
    </section>
  );
}

/** What a visit that isn't a job is called in its row ("Estimate: Jane Doe · Roof"). */
const KIND_TEXT: Record<string, string> = { assessment: "Estimate", task: "Task", event: "Team event" };

const peopleLine = (v: ScheduleVisit) => [v.town, v.people.map((p) => p.name.split(" ")[0]).join(", ")].filter(Boolean).join(" · ") || " ";

function Lane({ group, children }: { group: ScheduleGroup; children: ReactNode }) {
  const n = group.visits.length + group.events.length;
  return (
    <div className={styles.lane}>
      <div className={styles.laneHead}>
        {group.kind === "calendar" ? <Icon name="calendarCheck" size={15} /> : <span className={styles.dot} style={{ background: group.color || "var(--text-4)" }} aria-hidden="true" />}
        {group.name}
        <span className={styles.laneCount}>{n}</span>
      </div>
      {children}
    </div>
  );
}

function EventRow({ event, span, estimate }: { event: CalendarItem; span: string; estimate: boolean }) {
  const body = (
    <>
      <span className={styles.stripe} style={{ background: event.color || "var(--glance-blue)" }} aria-hidden="true" />
      <span className={styles.rowMain}>
        <span className={styles.rowTime}>{span}</span>
        <span className={styles.rowTitle}>{event.title}</span>
        <span className={styles.rowSub}>{[event.location, event.calendar].filter(Boolean).join(" · ")}</span>
      </span>
      <span className={styles.state}>{estimate ? "Estimate" : "Calendar"}</span>
    </>
  );
  return event.url ? <a className={styles.row} href={event.url} target="_blank" rel="noreferrer noopener">{body}</a> : <div className={styles.row}>{body}</div>;
}

/* ------------------------------------------------------------ KPI tiles */

function Chip({ now, before, label, higherIsBetter = true, money = true }: { now: number | null; before: number | null; label: string; higherIsBetter?: boolean; money?: boolean }) {
  const c = change(now, before);
  if (!c) return null;
  const good = c.direction === "same" ? undefined : (c.direction === "up") === higherIsBetter ? "good" : "bad";
  const arrow = c.direction === "up" ? "▲" : c.direction === "down" ? "▼" : "";
  const amount = c.share !== null && money ? `${Math.round(Math.abs(c.share) * 100)}%` : money ? formatMoneyCompact(Math.abs(c.by)) : `${Math.round(Math.abs(c.by) * 100)} pts`;
  return <span className={styles.chip} data-direction={good} title={label}>{c.direction === "same" ? `Same as ${label}` : `${arrow} ${amount} vs ${label}`}</span>;
}

function Tile({ icon, tone, label, value, sub, chip, children }: { icon: IconName; tone?: "green" | "red" | "amber"; label: string; value: string; sub?: ReactNode; chip?: ReactNode; children?: ReactNode }) {
  const toneClass = tone === "green" ? styles.iconGreen : tone === "red" ? styles.iconRed : tone === "amber" ? styles.iconAmber : "";
  return (
    <div className={styles.tile}>
      <div className={styles.tileTop}>
        <span className={`${styles.icon} ${toneClass}`} aria-hidden="true"><Icon name={icon} size={17} /></span>
        <span className={styles.tileLabel}>{label}</span>
      </div>
      <div className={styles.tileValue}>{value}</div>
      {sub && <div className={styles.tileSub}>{sub}</div>}
      {chip}
      {children}
    </div>
  );
}

export function KpiTiles({ brand, today, tz, sales, targets, history, pending, error, retry }: { brand: BrandChoice; today: string; tz: string; sales?: SalesData; targets?: TargetsData; history?: HistoryData; pending?: boolean; error?: unknown; retry?: () => void }) {
  const w = windows(today);
  const sums = useMemo(() => {
    if (!sales) return null;
    const quotes = saleQuotes(sales.quotes, tz);
    const wins = saleQuotes(sales.wins, tz);
    const month = sold(quotes, w.month, tz, brand);
    const goal = targets ? goalFor(targets.goals, w.month.from, brand) : null;
    const lastMonthCustomers = newCustomers(wins, w.lastMonth, tz, brand, history?.firstJob);
    const customers = newCustomers(wins, w.month, tz, brand, history?.firstJob);
    return {
      month,
      lastMonth: sold(quotes, w.lastMonthSoFar, tz, brand),
      lastYear: sold(quotes, w.lastYearSoFar, tz, brand),
      pace: monthPace({ sold: month.value, goal, today }),
      close: closeRate(quotes, w.last30, tz, brand),
      closeBefore: closeRate(quotes, w.prior30, tz, brand),
      ticket: averageTicket(quotes, w.last30, tz, brand),
      ticketBefore: averageTicket(quotes, w.prior30, tz, brand),
      spend: targets ? spendFor(targets.spend, w.month.from, brand) : null,
      customers,
      cpc: costPerCustomer(targets ? spendFor(targets.spend, w.month.from, brand) : null, customers),
      cpcBefore: costPerCustomer(targets ? spendFor(targets.spend, w.lastMonth.from, brand) : null, lastMonthCustomers),
    };
  }, [sales, targets, history, brand, today, tz, w.month, w.lastMonth, w.lastMonthSoFar, w.lastYearSoFar, w.last30, w.prior30]);
  if (!sums && error) return <section className={`${styles.card} ${styles.span12}`} aria-label="Sales numbers"><ErrorState compact error={error} onRetry={retry} title="Couldn't load the sales numbers" /></section>;
  if (!sums) return <section className={`${styles.tiles} ${styles.span12}`} aria-label="Sales numbers">{[0, 1, 2, 3].map((i) => <div key={i} className={styles.tile}>{pending && <Skeleton height={60} />}</div>)}</section>;
  const p = sums.pace;
  return (
    <section className={`${styles.tiles} ${styles.span12}`} aria-label="Sales numbers">
      <Tile
        icon="dollar"
        tone="green"
        label="Sold this month"
        value={formatMoney(sums.month.value)}
        sub={p.goal === null ? <Link className={styles.link} to="/settings?tab=sales-goals">Set a goal</Link> : `of ${formatMoney(p.goal)} · ${p.onPace ? "on pace" : `behind by ${formatMoney(p.behindBy)} for day ${p.day}`}`}
        chip={sums.lastYear.value > 0 ? <Chip now={sums.month.value} before={sums.lastYear.value} label="last year" /> : <Chip now={sums.month.value} before={sums.lastMonth.value} label="last month" />}
      />
      <Tile
        icon="percent"
        label="Close rate, last 30 days"
        value={percent(sums.close.rate)}
        sub={`${sums.close.won} won of ${plural(sums.close.sent, "quote")} sent (${sums.close.lost} lost, ${sums.close.open} waiting)`}
        chip={<Chip now={sums.close.rate} before={sums.closeBefore.rate} label="the 30 days before" money={false} />}
      />
      <Tile
        icon="receipt"
        tone="amber"
        label="Average ticket, last 30 days"
        value={sums.ticket.average === null ? "–" : formatMoney(sums.ticket.average)}
        sub={`${plural(sums.ticket.count, "sale")}, ${formatMoney(sums.ticket.value)}`}
        chip={<Chip now={sums.ticket.average} before={sums.ticketBefore.average} label="the 30 days before" />}
      />
      <Tile
        icon="megaphone"
        tone="red"
        label="Cost per customer, this month"
        value={sums.cpc === null ? "–" : formatMoney(sums.cpc)}
        sub={sums.spend === null ? <Link className={styles.link} to="/settings?tab=ad-spend">Add this month's ad spend</Link> : `${formatMoney(sums.spend)} spent, ${plural(sums.customers, "new customer")}`}
        chip={<Chip now={sums.cpc} before={sums.cpcBefore} label="last month" higherIsBetter={false} />}
      />
    </section>
  );
}

/* ------------------------------------------------------------ This month */

export function MonthCards({ brand, today, tz, sales, targets, schedule, rebook, canEdit, companyId, error, retry }: { brand: BrandChoice; today: string; tz: string; sales?: SalesData; targets?: TargetsData; schedule?: ScheduleData; rebook?: Record<Brand, number>; canEdit: boolean; companyId: string; error?: unknown; retry?: () => void }) {
  const brands: Brand[] = brand === "both" ? ["lights", "washing"] : [brand];
  if (!sales && error) return <section className={`${styles.card} ${styles.span12}`} aria-label="This month"><ErrorState compact error={error} onRetry={retry} title="Couldn't load this month's sales" /></section>;
  return (
    <section className={`${styles.months} ${styles.span12}`} aria-label="This month">
      {brands.map((b) => <MonthCard key={b} brand={b} today={today} tz={tz} sales={sales} targets={targets} schedule={schedule} rebook={rebook?.[b]} canEdit={canEdit} companyId={companyId} />)}
    </section>
  );
}

function MonthCard({ brand, today, tz, sales, targets, schedule, rebook, canEdit, companyId }: { brand: Brand; today: string; tz: string; sales?: SalesData; targets?: TargetsData; schedule?: ScheduleData; rebook?: number; canEdit: boolean; companyId: string }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const w = windows(today);
  const quotes = sales ? saleQuotes(sales.quotes, tz) : [];
  const month = sold(quotes, w.month, tz, brand);
  const goal = targets ? goalFor(targets.goals, w.month.from, brand) : null;
  const pace = monthPace({ sold: month.value, goal, today });
  const open = sales ? followUps(quotes, today, tz, brand).open : null;
  const booked = schedule ? bookedValue(schedule.visits, { from: today, to: addDays(today, 13) }, brand) : null;
  const save = useMutation({
    mutationFn: (amount: number | null) => saveGoal(companyId, w.month.from, brand, amount),
    onSuccess: () => { setEditing(false); toast.success("Goal saved"); },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["home", companyId, "targets"] }),
  });
  const color = brand === "lights" ? "var(--glance-red)" : "var(--glance-blue)";
  const r = 52;
  const length = 2 * Math.PI * r;
  return (
    <div className={styles.card}>
      <div className={styles.cardHead} style={{ flexWrap: "nowrap" }}>
        <h2 className={styles.cardTitle}><span className={`${styles.dot} ${brand === "lights" ? styles.dotRed : styles.dotBlue}`} aria-hidden="true" />This month · {BRAND_NAME[brand]}</h2>
        {canEdit && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Change this month's ${BRAND_SHORT[brand].toLowerCase()} goal`} onClick={() => setEditing((e) => !e)}><Icon name="edit" size={15} /></button>}
      </div>
      {editing && (
        <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className={styles.muted}>Goal for this month</span>
          <MoneyInput value={goal ?? 0} width={140} label={`${BRAND_NAME[brand]} goal`} onSave={(v) => save.mutate(v > 0 ? v : null)} />
        </div>
      )}
      <div className={styles.month}>
        <div className={styles.ring} role="img" aria-label={pace.goal === null ? `Sold ${formatMoney(month.value)}, no goal set` : `Sold ${formatMoney(month.value)} of a ${formatMoney(pace.goal)} goal`}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r={r} fill="none" stroke="var(--glass-line)" strokeWidth="10" />
            {(pace.share ?? 0) > 0 && <circle cx="60" cy="60" r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${length * (pace.share ?? 0)} ${length}`} />}
          </svg>
          <span className={styles.ringText}>
            <span className={styles.ringValue}>{sales ? formatMoneyCompact(month.value) : "…"}</span>
            <span className={styles.ringSub}>{pace.goal === null ? "sold" : `of ${formatMoneyCompact(pace.goal)}`}</span>
          </span>
        </div>
        <div className={styles.facts}>
          <div className={styles.fact}><span title={`Sent since ${followUpSinceText(today)}`}>Quotes waiting</span><strong>{open ? `${open.count} · ${formatMoneyCompact(open.value)}` : "…"}</strong></div>
          <div className={styles.fact}><span>Booked next 14 days</span><strong>{booked ? formatMoneyCompact(booked.value) : "…"}</strong></div>
          <div className={styles.fact}><span>Due for rebook</span><strong>{rebook ?? "…"}</strong></div>
          <div className={styles.fact}><span>Still needed for the goal</span><strong>{pace.goal === null ? (canEdit ? <button type="button" className={styles.link} style={{ background: "none", border: 0, padding: 0 }} onClick={() => setEditing(true)}>Set a goal</button> : "No goal") : formatMoney(pace.toGo ?? 0)}</strong></div>
          <div className={styles.fact}><span>Won this month</span><strong>{sales ? month.count : "…"}</strong></div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ Follow-ups */

export function FollowUps({ brand, today, tz, sales, pending, error, span = 7 }: { brand: BrandChoice; today: string; tz: string; sales?: SalesData; pending?: boolean; error?: unknown; span?: 12 | 7 | 5 }) {
  const [range, setRange] = useState<FollowUpRange>("3");
  const f = sales ? followUps(saleQuotes(sales.quotes, tz), today, tz, brand) : null;
  return (
    <section className={`${styles.card} ${SPAN_CLASS[span]}`} aria-labelledby="glance-followups">
      <div className={styles.cardHead}>
        <h2 id="glance-followups" className={styles.cardTitle}><Icon name="send" size={16} />Follow-ups</h2>
        <div className={styles.pills} role="group" aria-label="Days open">
          {FOLLOW_UP_RANGES.map((r) => <button key={r.key} type="button" aria-pressed={range === r.key} onClick={() => setRange(r.key)}>{r.label}{f ? ` · ${f[r.key].count}` : ""}</button>)}
        </div>
      </div>
      {pending && !f && <Skeleton height={120} radius={12} />}
      {Boolean(error) && <ErrorState compact error={error} title="Couldn't load your quotes" />}
      {f && (f[range].rows.length === 0 ? (
        <div className={styles.muted}>No quotes waiting {range === "30" ? "30 days or more" : range === "7" ? "7 to 29 days" : "3 to 6 days"}.</div>
      ) : (
        <div className={styles.list}>
          {f[range].rows.map((q) => (
            <Link key={q.id} className={styles.item} to={q.deal && q.clientId ? `/clients/${q.clientId}` : `/quotes/${q.id}`}>
              <span className={styles.itemMain}>
                <span className={styles.itemTitle}>{q.client || "No name"}<span className={styles.brandChip} data-brand={q.brand}>{BRAND_SHORT[q.brand]}</span></span>
                <span className={styles.itemSub}>{[q.source, `${plural(q.days, "day")} open`].filter(Boolean).join(" · ")}</span>
              </span>
              <span className={styles.itemRight}><span className={styles.amount}>{formatMoney(q.value)}</span></span>
            </Link>
          ))}
        </div>
      ))}
      {f && sales && (
        <div className={styles.cardFoot}>
          <span>This range {formatMoney(f[range].value)}</span>
          <span>All open since {followUpSinceText(today)} {formatMoney(f.open.value)}</span>
          <span>Never priced: {neverPriced(sales.leads, brand)}</span>
        </div>
      )}
    </section>
  );
}

/** "Jun 1, 2026": the first day a quote counts as a follow-up (core followUpSince). */
const followUpSinceText = (today: string) => new Date(`${followUpSince(today)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/* ------------------------------------------------------------ Money owed */

export function MoneyOwed({ brand, today, money, pending, error, span = 5 }: { brand: BrandChoice; today: string; money?: MoneyData; pending?: boolean; error?: unknown; span?: 12 | 7 | 5 }) {
  const owed = money ? moneyOwed(money.invoices, today, brand) : null;
  return (
    <section className={`${styles.card} ${SPAN_CLASS[span]}`} aria-labelledby="glance-owed">
      <div className={styles.cardHead}>
        <h2 id="glance-owed" className={styles.cardTitle}><Icon name="invoice" size={16} />Money owed</h2>
        <Link className={styles.link} to="/invoices">All invoices</Link>
      </div>
      {pending && !owed && <Skeleton height={120} radius={12} />}
      {Boolean(error) && !owed && <ErrorState compact error={error} title="Couldn't load the money owed" />}
      {owed && (owed.rows.length === 0 ? (
        <div className={styles.muted}>Nobody owes you anything right now.</div>
      ) : (
        <div className={styles.list}>
          {owed.rows.map((i) => (
            <Link key={i.id} className={styles.item} to={`/invoices/${i.id}`}>
              <span className={styles.itemMain}>
                <span className={styles.itemTitle}>{i.client || "No name"}</span>
                <span className={styles.itemSub}>{i.kind === "deposit" ? "Deposit" : "Invoice"}{i.number ? ` #${i.number}` : ""}</span>
              </span>
              <span className={styles.itemRight}>
                <span className={styles.amount}>{formatMoney(i.balance)}</span>
                {i.daysLate > 0 ? <span className={styles.late}>{plural(i.daysLate, "day")} late</span> : <span className={styles.itemSub}>Not due yet</span>}
              </span>
            </Link>
          ))}
        </div>
      ))}
      {owed && (
        <div className={styles.cardFoot}>
          <span>{plural(owed.count, "unpaid invoice")}, {formatMoney(owed.total)}</span>
          <span style={owed.pastDue.count ? { color: "var(--bad)", fontWeight: 700 } : undefined}>Past due {formatMoney(owed.pastDue.total)}</span>
          {owed.deposits.count > 0 && <span>Deposits {formatMoney(owed.deposits.total)}</span>}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------ Needs attention */

/** Needs attention's "Quote #12 approved: convert to a job" (public.dashboard). */
const APPROVED_QUOTE = / approved: convert to a job$/;
const ATTENTION_ICON: Record<string, IconName> = { quote: "quote", invoice: "invoice", equipment: "truck", autopay_failed: "card", autopay_approval: "card", visit_change: "calendar", request: "requests", roof: "roofing" };

/**
 * The few things that need someone and aren't on another card: autopay that failed or waits for an
 * OK, quotes with changes asked or approved and waiting to be a job, a client asking to move a
 * visit, equipment coming due. Hidden when there's nothing. Weather holds are left out (no weather on
 * this page), late invoices when Money owed is showing them, and approved quotes when Accepted is.
 */
export function Attention({ money, accepted = false }: { money: boolean; accepted?: boolean }) {
  const session = useSession();
  const tz = session.company.timezone;
  const dashboard = useQuery({ queryKey: ["dashboard", session.company.id], queryFn: () => api.get<Dashboard>("/dashboard"), refetchInterval: 60_000, meta: { silent: true } });
  const gear = useEquipmentDue(session.company.id, { enabled: managesEquipment(session) });
  const papers = usePaperwork(session.company.id, { enabled: managesEquipment(session) });
  const changes = usePendingChanges(true);
  const items = useMemo(() => {
    const plans = groupByEquipment(gear.data?.filter((r) => r.equipment_status === "active" && r.state !== "ok"));
    const due = [
      ...(papers.data ?? []).filter((p) => p.equipment_status === "active" && p.state !== "ok").map((p) => ({ id: p.equipment_id, n: nextUp([], [p])!, machine: p.equipment_name })),
      ...[...plans.values()].map((r) => ({ id: r[0].equipment_id, n: nextUp(r, [])!, machine: r[0].equipment_name })),
    ];
    const equipment: Dashboard["attention"] = due.slice(0, 3).map(({ id, n, machine }) => ({ kind: "equipment", title: `${n.name} ${n.state === "overdue" ? "overdue" : "coming due"}`, detail: `${machine} · ${n.summary}`, link: `/equipment/${id}` }));
    const asks: Dashboard["attention"] = (changes.data ?? []).slice(0, 5).map((r) => ({ kind: "visit_change", title: `${r.client?.display_name ?? "A client"} asked ${askedFor(r, tz, session.company.settings)}`, detail: r.visit?.title ?? null, link: changeLink(r) }));
    // An approved quote waiting to be a job is on the Accepted card when it's showing.
    const fromServer = (dashboard.data?.attention ?? []).filter((a) => a.kind !== "visit" && !(money && a.kind === "invoice") && !(accepted && a.kind === "quote" && APPROVED_QUOTE.test(a.title)));
    return [...asks, ...fromServer, ...equipment];
  }, [dashboard.data?.attention, gear.data, papers.data, changes.data, tz, session.company.settings, money, accepted]);
  if (!items.length) return null;
  return (
    <section className={`${styles.card} ${styles.span12}`} aria-labelledby="glance-attention">
      <h2 id="glance-attention" className={styles.cardTitle}><Icon name="alert" size={16} />Needs attention <span className="badge">{items.length}</span></h2>
      <div className={styles.list}>
        {items.map((item, i) => (
          <Link key={`${item.link}-${i}`} to={item.link} className={styles.item}>
            <span className={styles.itemMain}>
              <span className={styles.itemTitle}><Icon name={ATTENTION_ICON[item.kind] ?? "alert"} size={15} />{item.title}</span>
              {item.detail && <span className={styles.itemSub}>{item.detail}</span>}
            </span>
            <Icon name="chevronRight" size={16} />
          </Link>
        ))}
      </div>
    </section>
  );
}

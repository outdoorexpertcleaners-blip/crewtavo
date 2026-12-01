/**
 * Weekly reviews, on the office's home page: "This week: N reviews" (Monday to Sunday), a small bar
 * chart of the last 8 weeks, this week's reviews (stars, customer, a few words, the day, and who
 * earned it), and each person's bonus so far this week (their reviews × the bonus per review,
 * Settings → Sales goals; each person credited earns the whole bonus).
 *
 * Reviews come from two places and show the same: the ones typed in with "Log a review", and the
 * ones the Google Business Profile app brings in by itself when it's connected (the server credits
 * those to the customer's latest job's crew when it can, services/reviewCredits.ts). A review nobody
 * is credited with asks "Who earned it?"; the office sets or changes it with one click.
 *
 * Everyone on the office side sees the card; owners, admins and the office log reviews and change
 * who earned them (data.ts glanceAccess). The rules are core reviewCredits.ts's; the reads and
 * writes are ./data.ts.
 */
import { bonusTotals, needsCredit, REVIEW_SOURCES, reviewsIn, shortText, sourceLabel, weeklyCounts, type CreditReview, type ReviewSource } from "@crewtavo/core/reviewCredits";
import { weekOf } from "@crewtavo/core/crewHours";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";

import { toast } from "@/lib/toast";
import { ClientPicker, type PickedClient } from "../../clients/ClientForm";
import { bonusMoney, homeKey, loadReviewCrew, logReview, setReviewCredits, type ReviewsData, type TeamPerson } from "./data";
import styles from "./Glance.module.css";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const weekLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "numeric", day: "numeric", timeZone: "UTC" });
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** "★★★★☆", with the number for screen readers. */
function Stars({ rating }: { rating: number | null }) {
  if (rating === null) return null;
  return <span className={styles.stars} role="img" aria-label={`${rating} out of 5 stars`}>{"★".repeat(rating)}<span className={styles.starsOff}>{"★".repeat(5 - rating)}</span></span>;
}

export function ReviewsCard({ today, data, pending, error, retry, bonus, canLog, companyId, tz }: { today: string; data?: ReviewsData; pending?: boolean; error?: unknown; retry?: () => void; bonus: number; canLog: boolean; companyId: string; tz: string }) {
  const [logging, setLogging] = useState(false);
  const [crediting, setCrediting] = useState<CreditReview | null>(null);
  const week = weekOf(today);
  const names = useMemo(() => new Map((data?.team ?? []).map((p) => [p.userId, p.name])), [data?.team]);
  const list = data ? reviewsIn(data.reviews, week.from, week.to) : [];
  const weeks = data ? weeklyCounts(data.reviews, today) : [];
  const tallest = Math.max(1, ...weeks.map((w) => w.count));
  const totals = bonusTotals(list, bonus, names);
  const earnedBy = (r: CreditReview) => r.credited.map((id) => first(names.get(id) ?? "Team member")).join(", ");
  return (
    <section className={`${styles.card} ${styles.span12}`} aria-labelledby="glance-reviews">
      <div className={styles.cardHead}>
        <h2 id="glance-reviews" className={styles.cardTitle}><Icon name="star" size={16} />Weekly reviews</h2>
        {canLog && <button type="button" className="btn btn-sm" onClick={() => setLogging(true)}><Icon name="plus" size={15} />Log a review</button>}
      </div>
      {pending && !data && <Skeleton height={110} radius={12} />}
      {Boolean(error) && !data && <ErrorState compact error={error} onRetry={retry} title="Couldn't load the reviews" />}
      {data && (
        <>
          <div className={styles.rateRow}>
            <div>
              <div className={styles.tileLabel}>This week, Monday to Sunday</div>
              <div className={styles.tileValue}>This week: {plural(list.length, "review")}</div>
            </div>
            <div className={styles.weekBars} role="img" aria-label={`Reviews a week, the last 8 weeks: ${weeks.map((w) => w.count).join(", ")}`}>
              {weeks.map((w, i) => (
                <span key={w.from} className={styles.weekBar} data-now={i === weeks.length - 1 || undefined} title={`Week of ${weekLabel(w.from)}: ${plural(w.count, "review")}`}>
                  <span className={styles.weekBarFill} style={{ height: `${Math.max(w.count ? 8 : 2, Math.round((w.count / tallest) * 100))}%` }} />
                  <span className={styles.weekBarLabel}>{weekLabel(w.from)}</span>
                </span>
              ))}
            </div>
          </div>
          {list.length === 0 ? (
            <div className={styles.muted}>No reviews yet this week.{canLog ? " Log one when it comes in." : ""}</div>
          ) : (
            <div className={styles.list}>
              {list.map((r) => (
                <div key={`${r.kind}-${r.id}`} className={`${styles.item} ${styles.reviewItem}`}>
                  <span className={styles.itemMain}>
                    <span className={styles.itemTitle}>
                      <Stars rating={r.rating} />
                      <span className={styles.reviewName}>{r.clientName ?? r.reviewer ?? "A Google user"}</span>
                      <span className={styles.sourceChip}>{sourceLabel(r.source)}</span>
                    </span>
                    {r.text && <span className={styles.reviewText}>{shortText(r.text)}</span>}
                    <span className={styles.reviewSub}>{dayText(r.day)}{r.credited.length ? ` · Earned by ${earnedBy(r)}${r.auto ? " (from their last job)" : ""}` : ""}</span>
                  </span>
                  <span className={styles.itemRight}>
                    {needsCredit(r) ? (
                      canLog ? <button type="button" className={`btn btn-sm ${styles.whoEarned}`} onClick={() => setCrediting(r)}>Who earned it?</button> : <span className={styles.needsWho}>Who earned it?</span>
                    ) : canLog ? (
                      <button type="button" className="btn btn-sm btn-ghost" aria-label={`Change who earned ${r.clientName ?? r.reviewer ?? "this"} review`} onClick={() => setCrediting(r)}><Icon name="edit" size={15} /></button>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className={styles.cardFoot}>
            <span>Bonus this week ({bonusMoney(bonus)} a review):</span>
            {totals.length === 0 ? <span>nobody yet</span> : totals.map((t) => <span key={t.userId}><strong>{first(t.name)}</strong> {t.count} · {bonusMoney(t.amount)}</span>)}
          </div>
        </>
      )}
      {canLog && data && (
        <>
          <LogReviewDialog open={logging} onClose={() => setLogging(false)} companyId={companyId} tz={tz} today={today} team={data.team} />
          <CreditDialog review={crediting} onClose={() => setCrediting(null)} companyId={companyId} tz={tz} team={data.team} />
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------ Who earned it (checkboxes) */

/** The people who can be credited: everyone on the team, minus subcontractors, active first by name; plus anyone already credited who's left. */
export function creditChoices(team: readonly TeamPerson[], chosen: readonly string[] = []): TeamPerson[] {
  return team
    .filter((p) => p.role !== "subcontractor" && (p.active || chosen.includes(p.userId)))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}

function WhoEarnedIt({ team, value, onChange, note }: { team: readonly TeamPerson[]; value: readonly string[]; onChange: (ids: string[]) => void; note?: string }) {
  const people = creditChoices(team, value);
  return (
    <fieldset className={styles.earned}>
      <legend className="small strong">Who earned it</legend>
      {note && <span className="muted small">{note}</span>}
      <div className={styles.earnedList}>
        {people.map((p) => (
          <label key={p.userId} className={styles.earnedPerson}>
            <input type="checkbox" checked={value.includes(p.userId)} onChange={(e) => onChange(e.target.checked ? [...value, p.userId] : value.filter((id) => id !== p.userId))} />
            {p.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The query that guesses who earned a review: the customer's latest job's crew (data.ts loadReviewCrew). */
export const crewKey = (companyId: string, clientId: string, day: string) => ["home", companyId, "review-crew", clientId, day];

/**
 * Who's ticked: what the person ticked, once they've touched the boxes; until then the guess (the
 * customer's latest job's crew). So a guess that arrives late never undoes a choice.
 */
export const earnedChoice = (touched: readonly string[] | null, guess: readonly string[] | undefined): string[] => [...(touched ?? guess ?? [])];

/**
 * The guess, kept to people who can be ticked: still on the team and not a subcontractor. A sub
 * who was on the customer's last job isn't in the boxes, so ticking them by guess would credit
 * someone nobody could untick (and the database turns them away).
 */
export const eligibleGuess = (guess: readonly string[] | undefined, team: readonly TeamPerson[]): string[] | undefined => {
  if (!guess) return guess;
  const ok = new Set(team.filter((p) => p.active && p.role !== "subcontractor").map((p) => p.userId));
  return guess.filter((id) => ok.has(id));
};

/** The 1-5 star picker: one Tab stop, arrow keys move it (the usual radio buttons pattern). */
function StarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    const to = e.key === "Home" ? 1 : e.key === "End" ? 5 : step ? Math.min(5, Math.max(1, value + step)) : 0;
    if (!to) return;
    e.preventDefault();
    onChange(to);
    e.currentTarget.querySelectorAll<HTMLButtonElement>("button")[to - 1]?.focus();
  };
  return (
    <div className={styles.starPicker} role="radiogroup" aria-labelledby="log-review-stars" onKeyDown={move}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} tabIndex={value === n ? 0 : -1} aria-label={`${n} ${n === 1 ? "star" : "stars"}`} data-on={n <= value || undefined} onClick={() => onChange(n)}>★</button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ Log a review */

export function LogReviewDialog({ open, onClose, companyId, tz, today, team, initial }: { open: boolean; onClose: () => void; companyId: string; tz: string; today: string; team: readonly TeamPerson[]; initial?: { client?: PickedClient } }) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState(today);
  const [rating, setRating] = useState(5);
  const [client, setClient] = useState<PickedClient>(initial?.client ?? null);
  const [reviewer, setReviewer] = useState(initial?.client?.display_name ?? "");
  const [text, setText] = useState("");
  const [source, setSource] = useState<ReviewSource>("google");
  const [touched, setTouched] = useState<string[] | null>(null);
  // The review once it's saved: if saving who earned it then fails, trying again only saves that,
  // so the same review is never logged twice.
  const [savedId, setSavedId] = useState<string | null>(null);
  const guess = useQuery({
    queryKey: crewKey(companyId, client?.id ?? "", day),
    queryFn: () => loadReviewCrew(companyId, tz, client!.id, day),
    enabled: open && Boolean(client),
    meta: { silent: true },
  });
  const guessed = eligibleGuess(guess.data, team);
  const earned = earnedChoice(touched, client ? guessed : []);
  // Still finding the last job's crew: wait, so a quick save doesn't credit nobody.
  const lookingUp = Boolean(client) && touched === null && guess.isPending;
  const reset = () => {
    setDay(today);
    setRating(5);
    setClient(null);
    setReviewer("");
    setText("");
    setSource("google");
    setTouched(null);
    setSavedId(null);
  };
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["home", companyId, "reviews"] });
  const close = () => {
    // A review saved without its credits still shows on the card, asking "Who earned it?".
    if (savedId) refresh();
    reset();
    save.reset();
    onClose();
  };
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => {
      if (!reviewer.trim()) throw new Error("Type the reviewer's name.");
      return logReview(companyId, { day, rating, clientId: client?.id ?? null, reviewer, text, source, earnedBy: earned }, savedId, setSavedId);
    },
    onSuccess: () => {
      toast.success("Review logged");
      refresh();
      reset();
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={close} title="Log a review" description="A review a customer left. Whoever earned it gets the review bonus.">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!lookingUp) save.mutate(); }}>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <Field label="Date">
            <input className="input" type="date" value={day} max={today} required onChange={(e) => { setDay(e.target.value || today); }} />
          </Field>
          <Field label="Where">
            <select className="input" value={source} onChange={(e) => setSource(e.target.value as ReviewSource)}>
              {REVIEW_SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </Field>
        </div>
        <div className={styles.earned}>
          <span id="log-review-stars" className="small strong">Stars</span>
          <StarPicker value={rating} onChange={setRating} />
        </div>
        <Field label="Customer" optional hint="Picking the customer ticks everyone who worked their last job.">
          <ClientPicker
            value={client}
            allowCreate={false}
            onChange={(c) => {
              setClient(c);
              setTouched(null);
              if (c && !reviewer.trim()) setReviewer(c.display_name);
            }}
          />
        </Field>
        <Field label="Reviewer's name">
          <input className="input" value={reviewer} maxLength={200} required onChange={(e) => setReviewer(e.target.value)} />
        </Field>
        <Field label="What they said" optional>
          <textarea className="input" rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <WhoEarnedIt
          team={team}
          value={earned}
          onChange={setTouched}
          note={client ? (guess.isPending ? "Looking up who worked their last job…" : guessed?.length ? "Ticked: everyone who worked their last job. Change it if someone else earned it." : "Nobody worked a job for them in the last 60 days. Tick who earned it.") : "Pick the customer to tick their last job's crew, or tick people yourself."}
        />
        {savedId && save.error ? <p className="small muted">The review is saved; only who earned it still needs saving. Log review tries that again.</p> : null}
        <FormError error={save.error} />
        <div className="form-actions">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending || lookingUp} disabled={lookingUp}>Log review</Button>
        </div>
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------ Change who earned a review */

export function CreditDialog({ review, onClose, companyId, tz, team }: { review: CreditReview | null; onClose: () => void; companyId: string; tz: string; team: readonly TeamPerson[] }) {
  const queryClient = useQueryClient();
  const [touched, setTouched] = useState<string[] | null>(null);
  // Nobody credited yet: start from the customer's last job's crew, so it's usually one click.
  const guess = useQuery({
    queryKey: crewKey(companyId, review?.clientId ?? "", review?.day ?? ""),
    queryFn: () => loadReviewCrew(companyId, tz, review!.clientId!, review!.day),
    enabled: Boolean(review?.clientId) && Boolean(review && needsCredit(review)),
    meta: { silent: true },
  });
  const earned = review ? earnedChoice(touched, needsCredit(review) ? eligibleGuess(guess.data, team) : review.credited) : [];
  const close = () => {
    setTouched(null);
    onClose();
  };
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => setReviewCredits(companyId, review!.kind, review!.id, earned),
    onSuccess: () => {
      toast.success(earned.length ? "Saved who earned it" : "Nobody is credited with it now");
      void queryClient.invalidateQueries({ queryKey: ["home", companyId, "reviews"] });
      close();
    },
  });
  const who = review ? review.clientName ?? review.reviewer ?? "A Google user" : "";
  return (
    <Dialog open={Boolean(review)} onClose={close} title="Who earned it?" description={review ? `${who}'s review, ${dayText(review.day)}. Each person ticked gets the whole bonus.` : undefined} size="sm">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <WhoEarnedIt team={team} value={earned} onChange={setTouched} note={review && needsCredit(review) && review.clientId ? (eligibleGuess(guess.data, team)?.length ? "Ticked: everyone who worked their last job." : undefined) : undefined} />
        <FormError error={save.error} />
        <div className="form-actions">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The home page's query key for the reviews (shared with GlancePage and the tests). */
export const reviewsKey = (companyId: string, today: string) => homeKey(companyId, "reviews", today);

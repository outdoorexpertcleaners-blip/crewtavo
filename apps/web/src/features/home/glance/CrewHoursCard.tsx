/**
 * Revenue per crew-hour, on the owner's home page: what each hour the crew spent on finished jobs
 * brought in, this week (Monday to Sunday) against last week, with a day at a time: tap a day to see
 * its revenue, crew-hours and $ per hour, tap it again (or Week) to go back. The sums and their rules
 * (what a visit is worth, which clock time counts) are core crewHours.ts's; the reads are
 * ./data.ts loadCrewHours. Owners and admins only (data.ts glanceAccess.crewHours).
 */
import { crewHourWeeks, MIN_CREW_HOURS, type CrewHourDay } from "@crewtavo/core/crewHours";
import type { BrandChoice } from "@crewtavo/core/homeDashboard";
import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { formatMoney } from "@/lib/format";
import type { CrewHoursData } from "./data";
import styles from "./Glance.module.css";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/**
 * "6.5 crew-hours". Core doesn't round, so it's rounded here, once, to a tenth. Rounded down where
 * there's no rate yet, so 0.97 hours never reads "1 crew-hour" beside "shows from 1 crew-hour on".
 */
const hoursText = (hours: number, rounding: (n: number) => number = Math.round) => {
  const h = rounding(hours * 10) / 10;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} ${h === 1 ? "crew-hour" : "crew-hours"}`;
};
/** Some clock time but no rate: under MIN_CREW_HOURS, which core won't divide by. The card says why. */
const tooFewHours = (d: Pick<CrewHourDay, "hours" | "rate">) => d.hours > 0 && d.rate === null;
const rateText = (rate: number | null) => (rate === null ? "–" : `${formatMoney(rate)}`);
const dayName = (day: string, style: "short" | "long" = "short") => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", style === "short" ? { weekday: "short", timeZone: "UTC" } : { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });

export function CrewHoursCard({ brand, today, tz, data, pending, error, retry, initialDay = null }: { brand: BrandChoice; today: string; tz: string; data?: CrewHoursData; pending?: boolean; error?: unknown; retry?: () => void; initialDay?: string | null }) {
  const [day, setDay] = useState<string | null>(initialDay);
  const weeks = useMemo(() => (data ? crewHourWeeks({ ...data, brand, timeZone: tz, today }) : null), [data, brand, tz, today]);
  const picked: CrewHourDay | null = weeks && day ? weeks.days.find((d) => d.day === day) ?? null : null;
  const shown = picked ?? weeks?.total ?? null;
  const tallest = weeks ? Math.max(1, ...weeks.days.map((d) => d.revenue)) : 1;
  // To the whole dollar, as it's shown, so a few cents' difference reads "Same as last week", not "▲ $0".
  // The difference of the two rates as they're shown, so "$50" against "Last week $50" never reads "▲ $1".
  const change = weeks && weeks.total.rate !== null && weeks.last.rate !== null ? Math.round(weeks.total.rate) - Math.round(weeks.last.rate) : null;
  return (
    <section className={`${styles.card} ${styles.span12}`} aria-labelledby="glance-crewhours">
      <div className={styles.cardHead}>
        <h2 id="glance-crewhours" className={styles.cardTitle}><Icon name="clock" size={16} />Revenue per crew-hour</h2>
        {weeks && (
          <div className={styles.pills} role="group" aria-label="Week or day">
            <button type="button" aria-pressed={day === null} onClick={() => setDay(null)}>This week</button>
          </div>
        )}
      </div>
      {pending && !data && <Skeleton height={110} radius={12} />}
      {Boolean(error) && !data && <ErrorState compact error={error} onRetry={retry} title="Couldn't load the crew's hours" />}
      {weeks && shown && (
        <>
          <div className={styles.rateRow}>
            <div>
              <div className={styles.tileLabel}>{picked ? dayName(picked.day, "long") : "This week, Monday to Sunday"}</div>
              <div className={styles.tileValue}>{rateText(shown.rate)}<span className={styles.perHour}> / crew-hour</span></div>
              <div className={styles.tileSub}>
                {shown.visits ? `${formatMoney(shown.revenue)} from ${plural(shown.visits, "finished job visit")} · ${hoursText(shown.hours, shown.rate === null ? Math.floor : Math.round)}` : picked ? "No finished jobs that day" : "No finished jobs yet this week"}
              </div>
            </div>
            {!picked && (
              <div className={styles.lastWeek}>
                <span className={styles.tileSub}>Last week {weeks.last.rate === null ? "–" : `${formatMoney(weeks.last.rate)} / crew-hour`}</span>
                {change !== null && (
                  <span className={styles.chip} data-direction={change > 0 ? "good" : change < 0 ? "bad" : undefined}>
                    {change === 0 ? "Same as last week" : `${change > 0 ? "▲" : "▼"} ${formatMoney(Math.abs(change))} vs last week`}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className={styles.dayChips} role="group" aria-label="Days of this week">
            {weeks.days.map((d) => (
              <button
                key={d.day}
                type="button"
                className={styles.dayChip}
                aria-pressed={day === d.day}
                data-today={d.day === today || undefined}
                aria-label={`${dayName(d.day, "long")}: ${d.visits ? `${formatMoney(d.revenue)}, ${hoursText(d.hours, d.rate === null ? Math.floor : Math.round)}, ${rateText(d.rate)} a crew-hour` : "no finished jobs"}`}
                onClick={() => setDay(day === d.day ? null : d.day)}
              >
                <span className={styles.dayBar} aria-hidden="true"><span style={{ height: `${Math.round((d.revenue / tallest) * 100)}%` }} /></span>
                <span className={styles.dayLabel}>{dayName(d.day)}</span>
                <span className={styles.dayRate}>{d.rate === null ? "–" : formatMoney(d.rate)}</span>
              </button>
            ))}
          </div>
          {!weeks.hasClock ? (
            <div className={styles.muted}>Fills in once the crew clocks in on jobs in the app.</div>
          ) : tooFewHours(shown) ? (
            <div className={styles.muted}>Not enough clock time yet: the $ per crew-hour shows from {hoursText(MIN_CREW_HOURS)} on.</div>
          ) : shown.unclocked > 0 ? (
            <div className={styles.muted}>{plural(shown.unclocked, "finished visit")} had no clock time, so {shown.unclocked === 1 ? "it's" : "they're"} in the revenue but not the average.</div>
          ) : null}
          <div className={styles.cardFoot}>
            <span>Finished job visits' worth ÷ the crew's clocked time on them. Breaks and the Driving clock aren't job time; the all-day washing or lights clock counts whole, drives between jobs included.</span>
          </div>
        </>
      )}
    </section>
  );
}

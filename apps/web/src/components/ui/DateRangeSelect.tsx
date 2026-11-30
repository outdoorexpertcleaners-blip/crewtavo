/**
 * The date range the sales board, the quotes list and the clients list filter by: This week, This
 * month, Last 90 days, Since June 1 (when GoHighLevel started tracking leads), This year or All time
 * (core salesDates.ts listRange, in the company's time zone). Each page remembers its own pick in this
 * browser and shows it in the address (?range=90d), so a view can be bookmarked or shared.
 */
import { isListRangeKey, LIST_RANGES, listRange, type ListRange, type ListRangeKey } from "@crewtavo/core/salesDates";
import { useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Icon } from "@/components/ui/Icon";
import { todayIn } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";

const storageKey = (page: string) => `date-range:${page}`;

// Browser storage can be off (a private window, blocked site data): the range then just isn't remembered.
function stored(page: string): string | null {
  try {
    return localStorage.getItem(storageKey(page));
  } catch {
    return null;
  }
}
function remember(page: string, key: ListRangeKey) {
  try {
    localStorage.setItem(storageKey(page), key);
  } catch {
    /* not remembered, still shown */
  }
}

/**
 * A page's date range: the one in the address, else the one this browser last used on the page,
 * else `fallback`. The address always says it once it isn't the page's default.
 */
export function useListRange(page: string, fallback: ListRangeKey): { range: ListRange; setRange: (key: ListRangeKey) => void } {
  const { company } = useSession();
  const [params, setParams] = useSearchParams();
  const inUrl = params.get("range");
  const saved = stored(page);
  const key: ListRangeKey = isListRangeKey(inUrl) ? inUrl : isListRangeKey(saved) ? saved : fallback;
  const today = todayIn(company.timezone);
  const range = useMemo(() => listRange(key, today, company.timezone), [key, today, company.timezone]);
  // A remembered range shows in the address too (and a stale one there is tidied away).
  useEffect(() => {
    if (inUrl === key || (key === fallback && inUrl === null)) return;
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (key === fallback) n.delete("range");
      else n.set("range", key);
      return n;
    }, { replace: true });
  }, [inUrl, key, fallback, setParams]);
  const setRange = (next: ListRangeKey) => {
    remember(page, next);
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (next === fallback) n.delete("range");
      else n.set("range", next);
      return n;
    }, { replace: true });
  };
  return { range, setRange };
}

export function DateRangeSelect({ range, onChange, label }: { range: ListRange; onChange: (key: ListRangeKey) => void; label?: string }) {
  label ??= t("Date range");
  return (
    <label className="select-pill range-pill">
      <Icon name="calendar" size={14} />
      <span className="range-pill-label">{label}</span>
      <select value={range.key} onChange={(e) => onChange(e.target.value as ListRangeKey)} aria-label={label}>
        {LIST_RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
      </select>
      <Icon name="chevronDown" size={14} />
    </label>
  );
}

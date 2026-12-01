/**
 * Settings → Ad spend: what was spent on ads and marketing each month, per brand and per source
 * (Facebook Ads, Yard signs, Google, Other, or a source of the business's own, best named like the
 * lead source on its clients). Typed in by hand for now; the home page divides the month's spend by
 * the new customers won that month (cost per customer). Connecting Facebook Ads to fill it in is
 * planned: the button is here, switched off. Kept in marketing_spend; only owners and admins change
 * it (the database says so too). A source at $0 isn't kept.
 */
import type { Brand } from "@crewtavo/core/pipeline";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { SaveStatus, useSaveStatus } from "@/components/ui/SaveStatus";
import { CardSkeleton, Loading } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { formatMoney, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { useSession } from "@/lib/session";
import { monthFromInput, monthLabel, SPEND_SOURCES, spendSources } from "./salesTargets";

const BRANDS: Array<{ key: Brand; label: string }> = [
  { key: "lights", label: "Christmas Lights" },
  { key: "washing", label: "Pressure Washing" },
];

export function AdSpendSettings() {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const [month, setMonth] = useState(`${todayIn(company.timezone).slice(0, 7)}-01`);
  const [brand, setBrand] = useState<Brand>("lights");
  const [added, setAdded] = useState<string[]>([]);
  const [newSource, setNewSource] = useState("");
  const key = ["ad-spend", company.id, month];
  const spend = useQuery({
    queryKey: key,
    queryFn: async () => unwrap(await supabase().from("marketing_spend").select("id, brand, source, amount").eq("company_id", company.id).eq("month", month)),
  });
  // The lead sources on the business's clients, offered as names for a new row.
  const leadSources = useQuery({
    queryKey: ["ad-spend", company.id, "lead-sources"],
    staleTime: 10 * 60_000,
    queryFn: async () => [...new Set((await everyRow(() => supabase().from("clients").select("id, lead_source").eq("company_id", company.id).not("lead_source", "is", null))).map((c) => c.lead_source!.trim()).filter(Boolean))].sort(),
  });
  const saving = useSaveStatus();
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async ({ source, amount }: { source: string; amount: number }) => {
      const db = supabase();
      if (amount > 0) unwrap(await db.from("marketing_spend").upsert({ company_id: company.id, month, brand, source, amount }, { onConflict: "company_id,month,brand,source" }));
      else unwrap(await db.from("marketing_spend").delete().eq("company_id", company.id).eq("month", month).eq("brand", brand).eq("source", source));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ["home", company.id] });
    },
  });

  const rows = (spend.data ?? []).filter((r) => r.brand === brand);
  const sources = spendSources([...rows.map((r) => r.source), ...added]);
  const amountOf = (source: string) => Number(rows.find((r) => r.source.toLowerCase() === source.toLowerCase())?.amount ?? 0);
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  const suggestions = spendSources([], leadSources.data ?? []).filter((s) => !(SPEND_SOURCES as readonly string[]).includes(s) && !sources.some((x) => x.toLowerCase() === s.toLowerCase()));
  const add = () => {
    const name = spendSources([newSource]).find((s) => !(SPEND_SOURCES as readonly string[]).includes(s)) ?? null;
    if (name && !sources.some((s) => s.toLowerCase() === name.toLowerCase())) setAdded((a) => [...a, name]);
    setNewSource("");
  };

  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>
        What you spent on ads and marketing each month. The home page divides it by the new customers you won that month to show your cost per customer. Name your own sources like the lead source on your clients.
      </p>
      <div className="row wrap" style={{ gap: 12, alignItems: "center" }}>
        <label className="row" style={{ gap: 8, alignItems: "center" }}>
          <span className="small strong">Month</span>
          <input className="input" type="month" value={month.slice(0, 7)} onChange={(e) => { const m = monthFromInput(e.target.value); if (m) { setMonth(m); setAdded([]); } }} style={{ width: 170 }} />
        </label>
        <div className="segmented" role="group" aria-label="Brand">
          {BRANDS.map((b) => <button key={b.key} type="button" aria-pressed={brand === b.key} onClick={() => { setBrand(b.key); setAdded([]); }}>{b.label}</button>)}
        </div>
        <button type="button" className="btn btn-sm" disabled title="Coming soon: Facebook Ads spend filled in by itself"><Icon name="link" size={15} />Connect Facebook Ads (coming soon)</button>
      </div>
      {spend.isPending ? (
        <Loading label="Loading your ad spend"><CardSkeleton lines={4} /></Loading>
      ) : spend.error ? (
        <div className="card"><ErrorState error={spend.error} onRetry={() => spend.refetch()} /></div>
      ) : (
        <section className="card card-pad stack" aria-labelledby="ad-spend-title">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 id="ad-spend-title" className="section-title" style={{ margin: 0 }}>{monthLabel(month, true)}</h2>
            <SaveStatus status={saving.status} />
          </div>
          {sources.map((source) => (
            <div key={`${brand}-${month}-${source}`} className="row-between" style={{ gap: 12 }}>
              <span className="strong">{source}</span>
              <MoneyInput value={amountOf(source)} width={140} label={`${source} spend`} onEdit={saving.edited} onSave={(amount) => void saving.track(save.mutateAsync({ source, amount }))} />
            </div>
          ))}
          <div className="row wrap" style={{ gap: 8 }}>
            <input className="input" list="ad-spend-sources" value={newSource} maxLength={60} placeholder="Another source, like Nextdoor" onChange={(e) => setNewSource(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} style={{ flex: "1 1 200px" }} />
            <datalist id="ad-spend-sources">{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
            <button type="button" className="btn btn-sm" onClick={add} disabled={!newSource.trim()}><Icon name="plus" size={15} />Add source</button>
          </div>
          <div className="row-between" style={{ borderTop: "1px solid var(--divider)", paddingTop: 12 }}>
            <span className="strong">Total</span>
            <span className="strong tabular">{formatMoney(total)}</span>
          </div>
          <FormError error={save.error} />
        </section>
      )}
    </div>
  );
}

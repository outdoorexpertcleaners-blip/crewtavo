/**
 * Settings → Sales goals: what the business wants to sell each month, for Pressure Washing and for
 * Christmas Lights, this year and next. The home page's "This month" ring and "Sold this month"
 * tile measure sales against them (its pencil changes this month's too). A month left at $0 has no
 * goal. Kept in sales_goals; only owners and admins change them (the database says so too).
 * Below them, the review bonus (ReviewBonusSettings.tsx): what each review pays whoever earned it.
 */
import type { Brand } from "@crewtavo/core/pipeline";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FormError } from "@/components/ui/Field";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { SaveStatus, useSaveStatus } from "@/components/ui/SaveStatus";
import { CardSkeleton, Loading } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { formatMoney, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { saveGoal } from "../home/glance/data";
import { ReviewBonusSettings } from "./ReviewBonusSettings";
import { goalMonths, monthLabel } from "./salesTargets";

const BRANDS: Array<{ key: Brand; label: string }> = [
  { key: "lights", label: "Christmas Lights" },
  { key: "washing", label: "Pressure Washing" },
];

export function SalesGoalsSettings() {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const months = goalMonths(todayIn(company.timezone));
  const [brand, setBrand] = useState<Brand>("lights");
  const key = ["sales-goals", company.id, months[0]];
  const goals = useQuery({
    queryKey: key,
    queryFn: async () => unwrap(await supabase().from("sales_goals").select("month, brand, amount").eq("company_id", company.id).gte("month", months[0]!).lte("month", months.at(-1)!)),
  });
  const saving = useSaveStatus();
  const save = useMutation({
    meta: { inline: true },
    mutationFn: ({ month, amount }: { month: string; amount: number }) => saveGoal(company.id, month, brand, amount > 0 ? amount : null),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ["home", company.id] });
    },
  });

  if (goals.isPending) return <Loading label="Loading your sales goals"><CardSkeleton lines={6} /></Loading>;
  if (goals.error) return <div className="card"><ErrorState error={goals.error} onRetry={() => goals.refetch()} /></div>;
  const amountOf = (month: string) => Number(goals.data.find((g) => g.month === month && g.brand === brand)?.amount ?? 0);
  const years = [months.slice(0, 12), months.slice(12)];

  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>
        What you want to sell each month, for each brand. The home page shows this month's sales against it and whether you're on pace. Leave a month at $0 for no goal.
      </p>
      <div className="segmented" role="group" aria-label="Brand" style={{ justifySelf: "start" }}>
        {BRANDS.map((b) => <button key={b.key} type="button" aria-pressed={brand === b.key} onClick={() => setBrand(b.key)}>{b.label}</button>)}
      </div>
      {years.map((list) => (
        <section key={list[0]} className="card card-pad stack" aria-labelledby={`goals-${list[0]}`}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 id={`goals-${list[0]}`} className="section-title" style={{ margin: 0 }}>{list[0]!.slice(0, 4)}</h2>
            <span className="muted small">Year total {formatMoney(list.reduce((s, m) => s + amountOf(m), 0))}</span>
          </div>
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
            {list.map((m) => (
              <label key={`${brand}-${m}`} className="stack-sm" style={{ gap: 4 }}>
                <span className="small strong">{monthLabel(m)}</span>
                <MoneyInput value={amountOf(m)} width={140} label={`${monthLabel(m, true)} goal`} onEdit={saving.edited} onSave={(amount) => void saving.track(save.mutateAsync({ month: m, amount }))} />
              </label>
            ))}
          </div>
        </section>
      ))}
      <div className="row" style={{ justifyContent: "flex-end" }}><SaveStatus status={saving.status} /></div>
      <FormError error={save.error} />
      <ReviewBonusSettings />
    </div>
  );
}

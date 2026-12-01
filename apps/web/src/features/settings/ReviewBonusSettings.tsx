/**
 * Settings → Sales goals → Review bonus: what each review pays the people who earned it
 * (settings.review_bonus, $10 unless set; core reviewCredits.ts reviewBonus). The home page's
 * Weekly reviews card and the crew's home show each person's bonus with it, and the payroll read
 * (GET /api/off-site/review-credits) sends it along. Each person credited with a review earns the
 * whole amount. Saved by itself through merge_company_settings, which only owners and admins get
 * through.
 */
import { DEFAULT_REVIEW_BONUS, MAX_REVIEW_BONUS, reviewBonus } from "@crewtavo/core/reviewCredits";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button, useJustDone } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";

/** The typed amount as a bonus, or null when it isn't one ($0 to $1,000, cents at most). */
export function bonusFromInput(value: string): number | null {
  const clean = value.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const n = Number(clean);
  return n <= MAX_REVIEW_BONUS ? n : null;
}

export function ReviewBonusSettings() {
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const saved = reviewBonus(company.settings);
  const [amount, setAmount] = useState(String(saved));
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const value = bonusFromInput(amount);
      if (value === null) throw new Error(`Enter an amount from $0 to $${MAX_REVIEW_BONUS.toLocaleString("en-US")}.`);
      unwrap(await supabase().rpc("merge_company_settings", { p_company: company.id, p_settings: { review_bonus: value } as never }));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["home", company.id] });
      session.refresh();
    },
  });
  const done = useJustDone(save);
  return (
    <form className="card card-pad stack" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <strong>Review bonus</strong>
      <Field label="Each review pays" hint={`For each review, everyone credited with it earns this much (it isn't split). The home page shows each person's reviews and bonus for the week. $${DEFAULT_REVIEW_BONUS} unless you change it.`}>
        <span className="input-group" style={{ maxWidth: 160 }}>
          <span className="addon">$</span>
          <input className="input" inputMode="decimal" aria-label="Bonus per review" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, "").slice(0, 7))} required />
        </span>
      </Field>
      <FormError error={save.error} />
      <div className="form-actions" style={{ justifyContent: "flex-start" }}>
        <Button type="submit" variant="primary" loading={save.isPending} done={done} disabled={bonusFromInput(amount) === saved}>Save</Button>
      </div>
    </form>
  );
}

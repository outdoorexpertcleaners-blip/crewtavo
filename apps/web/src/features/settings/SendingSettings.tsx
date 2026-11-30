/**
 * Settings → Sending: the safety lock on texts and emails to customers (routes/sending.ts,
 * core/sending.ts). Each brand is in Test or Live. In test mode the app texts and emails only the
 * test list below and the team; everything else is held, not sent. Switching a brand live takes a
 * second step on this page that says what will start going out. On the test site it can't be
 * switched live at all. Owners and admins.
 */
import { phoneDisplay } from "@crewtavo/core/phone";
import { SENDING_BRANDS, sendingBrandName, SENDING_LOCKED_REASON, type SendingMode } from "@crewtavo/core/sending";
import type { Brand } from "@crewtavo/core/pipeline";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { CardSkeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { sendingKey, useSending, type SendingState } from "./sending";

const lines = (list: readonly string[] | undefined, show: (s: string) => string = (s) => s) => (list ?? []).map(show).join("\n");

export function SendingSettings() {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const sending = useSending();
  const save = useMutation({
    meta: { inline: true },
    mutationFn: (body: Record<string, unknown>) => api.put<SendingState>("/settings/sending", body),
    onSuccess: (next) => queryClient.setQueryData(sendingKey(company.id), next),
  });

  if (sending.isPending) return <CardSkeleton lines={6} />;
  if (sending.error) return <ErrorState error={sending.error} onRetry={() => sending.refetch()} />;
  const state = sending.data;

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <div className="card card-pad stack-sm">
        <h2 className="section-title">Sending</h2>
        <p className="muted" style={{ margin: 0 }}>
          A safety lock on texts and emails to customers. While a brand is in <strong>Test</strong>, the app texts and emails only your test list and your team, and holds
          everything else: quotes, invoices, reminders, follow-ups, review requests and replies from Messages. Held messages aren't sent later. Switch a brand to{" "}
          <strong>Live</strong> when you're ready for its customers to hear from the app.
        </p>
      </div>

      {state.locked && (
        <div className="callout callout-info" role="status">
          <Icon name="lock" size={16} />
          <span className="grow"><span>{SENDING_LOCKED_REASON}</span> Texts and emails only go to the test list and the team here.</span>
        </div>
      )}

      <div className="card">
        {SENDING_BRANDS.map((brand) => (
          <BrandRow key={brand} brand={brand} state={state} saving={save.isPending} onSave={(mode, confirmLive) => save.mutate({ [brand]: mode, ...(confirmLive ? { confirm_live: true } : {}) })} />
        ))}
      </div>
      <FormError error={save.error} />

      <TestList state={state} />

      <div className="card card-pad stack-sm">
        <h3 className="section-title" style={{ fontSize: 16 }}>Who always gets them</h3>
        <p className="muted small" style={{ margin: 0 }}>
          Your team, whatever the mode: everyone in <Link to="/settings?tab=team">Settings → People</Link> (and anyone invited who hasn't signed in yet), and the business's own email and
          phone in <Link to="/settings?tab=company">Settings → Company</Link>. So invites, sign-in links and the office's own alerts keep working in test mode.
        </p>
        {state.team && (state.team.emails.length > 0 || state.team.phones.length > 0) && (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }} aria-label="The team's addresses and numbers">
            {state.team.emails.map((e) => <li key={`e-${e}`}>{e}</li>)}
            {state.team.phones.map((p) => <li key={`p-${p}`}>{phoneDisplay(p)}</li>)}
          </ul>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          A message about one brand follows that brand's switch. One about neither brand (a campaign, a booking confirmation, a client's sign-in code), or about a client whose
          brand the app can't tell (no quote or request that says washing or Christmas lights), goes to customers only once both are live, and postcards are only mailed then.
        </p>
      </div>
    </div>
  );
}

function BrandRow({ brand, state, saving, onSave }: { brand: Brand; state: SendingState; saving: boolean; onSave: (mode: SendingMode, confirmLive: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const live = state[brand] === "live";
  const name = sendingBrandName(brand);
  const id = `sending-${brand}`;
  return (
    <div className="card-row stack-sm" style={{ alignItems: "stretch" }}>
      <div className="row wrap" style={{ gap: 12 }}>
        <div className="grow stack-sm" style={{ gap: 2 }}>
          <label htmlFor={id} style={{ fontWeight: 600 }}>{name}</label>
          <span className="muted small" id={`${id}-state`}>
            {live ? "Live: texts and emails go to customers." : "Test: texts and emails only go to your test list and your team."}
          </span>
        </div>
        <span className={`badge ${live ? "badge-green" : ""}`}>{live ? "Live" : "Test"}</span>
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="switch"
          aria-describedby={`${id}-state`}
          checked={live}
          disabled={state.locked || saving || asking}
          title={state.locked ? SENDING_LOCKED_REASON : undefined}
          onChange={(e) => (e.target.checked ? setAsking(true) : onSave("test", false))}
        />
      </div>
      {asking && <GoLive brand={brand} state={state} saving={saving} onCancel={() => setAsking(false)} onConfirm={() => { onSave("live", true); setAsking(false); }} />}
    </div>
  );
}

/** The second step before a brand goes live: what will start reaching its customers. */
function GoLive({ brand, state, saving, onConfirm, onCancel }: { brand: Brand; state: SendingState; saving: boolean; onConfirm: () => void; onCancel: () => void }) {
  const name = sendingBrandName(brand);
  const other = brand === "washing" ? "lights" : "washing";
  const bothLive = state[other] === "live";
  const out = state.going_out;
  const sequences = (out?.sequences ?? []).filter((s) => s.brand === brand || s.brand === null);
  return (
    <div className="callout callout-warning" role="alertdialog" aria-labelledby={`golive-${brand}`}>
      <Icon name="alert" size={16} />
      <div className="grow stack-sm">
        <span id={`golive-${brand}`}>Switch {name.toLowerCase()} live?</span>
        <span>
          From now on the app texts and emails {name.toLowerCase()} customers, not just your test list. Anything on that reaches them starts going out, including:
        </span>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {(out?.automations ?? []).map((a) => <li key={`a-${a.name}`}>{a.name} ({a.by.join(" and ")})</li>)}
          {sequences.map((s) => <li key={`s-${s.name}`}>{s.name} (follow-up texts)</li>)}
          <li>Quotes, invoices, receipts and signed copies you send, and replies from Messages</li>
          <li>Quote follow-ups and invoice reminders that are on</li>
          {bothLive && <li>With both brands live: campaigns, booking confirmations, clients' sign-in codes and mailed postcards{out?.campaigns.length ? ` (${out.campaigns.length} scheduled)` : ""}</li>}
        </ul>
        {!bothLive && <span>While {sendingBrandName(other).toLowerCase()} stays in test, messages to clients whose brand the app can't tell are still held.</span>}
        <span>Messages held while it was in test mode aren't sent now.</span>
        <div className="row wrap" style={{ gap: 8 }}>
          <Button variant="danger-solid" loading={saving} onClick={onConfirm}>Yes, switch {name.toLowerCase()} live</Button>
          <Button onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    </div>
  );
}

function TestList({ state }: { state: SendingState }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const [emails, setEmails] = useState(lines(state.test_emails));
  const [phones, setPhones] = useState(lines(state.test_phones, phoneDisplay));
  const changed = emails !== lines(state.test_emails) || phones !== lines(state.test_phones, phoneDisplay);
  const save = useMutation({
    meta: { inline: true, success: "Test list saved" },
    mutationFn: () => api.put<SendingState>("/settings/sending", { test_emails: emails, test_phones: phones }),
    onSuccess: (next) => {
      queryClient.setQueryData(sendingKey(company.id), next);
      setEmails(lines(next.test_emails));
      setPhones(lines(next.test_phones, phoneDisplay));
      // Quo's panel shows the same test numbers.
      queryClient.invalidateQueries({ queryKey: ["apps"] });
    },
  });
  return (
    <form className="card card-pad stack-sm" aria-labelledby="sending-test-list" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <h3 id="sending-test-list" className="section-title" style={{ fontSize: 16 }}>Test list</h3>
      <span className="muted small">
        Always get the app's texts and emails, in test mode too. Use your own, a teammate's who agreed, or fake 555-01xx numbers. Apps → Quo uses these same test numbers.
      </span>
      <div className="form-grid">
        <Field label="Test email addresses" hint="One per line, up to 10.">
          <textarea className="input" rows={4} value={emails} onChange={(e) => { setEmails(e.target.value); save.reset(); }} placeholder="you@example.com" />
        </Field>
        <Field label="Test phone numbers" hint="One per line, up to 10.">
          <textarea className="input" rows={4} value={phones} onChange={(e) => { setPhones(e.target.value); save.reset(); }} placeholder="(470) 555-0101" />
        </Field>
      </div>
      <FormError error={save.error} />
      <div className="row"><Button type="submit" loading={save.isPending} disabled={!changed}>Save test list</Button></div>
    </form>
  );
}

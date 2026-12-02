/**
 * Quo on its app page (routes/quo.ts): the business's phone system, for texting from its own lines,
 * one per brand. Who is texted is Settings → Sending's: while a brand is in test mode the app texts
 * only the test numbers and the team about it, and a text to its line from anyone else is dropped
 * without being kept. The test numbers here are Settings → Sending's test phones, the same list.
 *
 * Practice mode tries it all without a Quo account: texts are marked sent without leaving Crewtavo,
 * and "Pretend a reply" files a text from a test number as if it came in. Connecting the real
 * workspace takes its API key and a line per brand; incoming texts come here only once someone asks
 * (a webhook in the Quo workspace).
 *
 * "Bring in past texts" (owners and admins, connected only) copies the lines' old conversations onto
 * the clients' timelines (POST /apps/quo/history, services/quoHistory.ts): "Check first" counts,
 * "Bring them in" files them, each pressing again by itself until Quo has no more. It only reads
 * from Quo; nothing is ever sent.
 */
import { phoneDisplay as formatPhone } from "@crewtavo/core/phone";
import type { QuoLine } from "@crewtavo/core/quo";
import { useMutation } from "@tanstack/react-query";
import { ADMINS } from "@crewtavo/core/roles";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { AppRow, QuoState } from "./catalog";

const QUO_API_SETTINGS = "https://my.quo.com/settings/api";

const numbersText = (list: readonly string[]) => list.map((n) => formatPhone(n)).join("\n");

export function QuoPanel({ app, onChanged }: { app: AppRow; onChanged: () => void }) {
  const state = app.quo ?? null;
  const [connecting, setConnecting] = useState(false);
  if (!state || connecting) {
    return (
      <>
        {!state && <PracticeCard onChanged={onChanged} />}
        <ConnectForm state={state} onSaved={() => { setConnecting(false); onChanged(); }} onCancel={state ? () => setConnecting(false) : undefined} />
      </>
    );
  }
  return (
    <>
      <section className="card card-pad stack-sm" aria-label="Quo" style={{ gap: 6 }}>
        <div className="row wrap" style={{ gap: 10 }}>
          <Icon name="check" size={16} />
          <span className="grow">
            {state.practice ? <><strong>Practice mode</strong>: no Quo account. Texts are marked sent but never leave the app.</> : <>Connected to your Quo workspace</>}
          </span>
          <Button size="sm" onClick={() => setConnecting(true)}>{state.practice ? "Connect your Quo account" : "Change"}</Button>
        </div>
        {!state.practice && (
          <dl className="kv">
            <dt>Washing texts from</dt><dd>{state.lines.washing ? `${state.lines.washing.name} · ${formatPhone(state.lines.washing.number)}` : "The lighting line"}</dd>
            <dt>Lights texts from</dt><dd>{state.lines.lights ? `${state.lines.lights.name} · ${formatPhone(state.lines.lights.number)}` : "The wash line"}</dd>
          </dl>
        )}
      </section>
      {state.test_only && <TestNumbersCard numbers={state.test_numbers} onChanged={onChanged} />}
      {!state.practice && <IncomingCard state={state} onChanged={onChanged} />}
      {!state.practice && <HistoryCard state={state} />}
      {state.test_only && <PretendCard numbers={state.test_numbers} />}
    </>
  );
}

function TestOnlyNote() {
  return (
    <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
      <Icon name="lock" size={16} />
      <span className="small">
        <strong>Test mode.</strong> While a brand is in test mode (<Link to="/settings?tab=sending">Settings → Sending</Link>), the app texts only your test numbers and your team
        about it, and drops texts to its line from any other number without keeping them. Its customers never hear from this app, and their texts stay in Quo only.
      </span>
    </div>
  );
}

function PracticeCard({ onChanged }: { onChanged: () => void }) {
  const [numbers, setNumbers] = useState("");
  const save = useMutation({
    meta: { inline: true, success: "Practice mode is on" },
    mutationFn: () => api.put(`/apps/quo/practice`, { test_numbers: numbers }),
    onSuccess: onChanged,
  });
  return (
    <section className="card card-pad stack" aria-labelledby="quo-practice-title">
      <div className="stack-sm" style={{ gap: 4 }}>
        <h2 id="quo-practice-title" className="section-title" style={{ fontSize: 16 }}>Try it first: practice mode</h2>
        <span className="muted small">No Quo account needed. Texts are marked sent without leaving the app, and you can pretend one of your test numbers texted back.</span>
      </div>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Test numbers" hint="One per line, up to 10. Use fake 555-01xx numbers, or your own cell.">
          <textarea className="input" rows={3} value={numbers} onChange={(e) => { setNumbers(e.target.value); save.reset(); }} placeholder={"(470) 555-0101\n(470) 555-0102"} />
        </Field>
        <FormError error={save.error} />
        <div className="row"><Button type="submit" variant="primary" loading={save.isPending}>Turn on practice mode</Button></div>
      </form>
    </section>
  );
}

function ConnectForm({ state, onSaved, onCancel }: { state: QuoState | null; onSaved: () => void; onCancel?: () => void }) {
  const hasKey = Boolean(state && !state.practice);
  const [key, setKey] = useState("");
  const [lines, setLines] = useState<QuoLine[] | null>(null);
  const [washing, setWashing] = useState(state?.lines.washing && !state.practice ? state.lines.washing.id : "");
  const [lights, setLights] = useState(state?.lines.lights && !state.practice ? state.lines.lights.id : "");
  const [numbers, setNumbers] = useState(numbersText(state?.test_numbers ?? []));
  const check = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ lines: QuoLine[] }>(`/apps/quo/lines`, key ? { api_key: key.trim() } : {}),
    onSuccess: (res) => {
      setLines(res.lines);
      const named = (word: RegExp) => res.lines.find((l) => word.test(l.name))?.id ?? "";
      if (!washing) setWashing(named(/wash|clean/i));
      if (!lights) setLights(named(/light|christmas/i));
    },
  });
  const save = useMutation({
    meta: { inline: true, success: "Quo connected, test only" },
    mutationFn: () => api.put(`/apps/quo/account`, { ...(key ? { api_key: key.trim() } : {}), washing_line_id: washing || null, lights_line_id: lights || null, ...(state ? {} : { test_numbers: numbers }) }),
    onSuccess: onSaved,
  });
  return (
    <section id="app-setup" className="card card-pad stack" aria-labelledby="quo-setup-title">
      <div className="stack-sm" style={{ gap: 4 }}>
        <h2 id="quo-setup-title" className="section-title" style={{ fontSize: 16 }}>{hasKey ? "Change your Quo connection" : "Connect your Quo account"}</h2>
        <span className="muted small">
          Texts go out from your own Quo lines and show in the Quo app like any other text. Quo bills texts sent this way from its prepaid credit (Quo: Settings → Billing).
        </span>
      </div>
      <TestOnlyNote />
      <ol className="app-steps">
        <li>
          <a className="btn btn-sm" href={QUO_API_SETTINGS} target="_blank" rel="noreferrer">Open Quo's API settings <Icon name="external" size={12} /></a>
          <span className="muted small" style={{ display: "block", marginTop: 4 }}>Only an owner or admin of the Quo workspace can make a key.</span>
        </li>
        <li>Make a key named <strong>Outdoor Expert app test</strong> and copy it.</li>
        <li>Paste it here and press <strong>Find my lines</strong>. It's checked with Quo, stored encrypted and never shown again.</li>
      </ol>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (lines || hasKey) save.mutate(); else check.mutate(); }}>
        <Field label="Quo API key" hint={hasKey ? "Leave empty to keep the key you saved." : undefined}>
          <div className="row" style={{ gap: 8 }}>
            <input className="input grow" type="password" value={key} onChange={(e) => { setKey(e.target.value); setLines(null); check.reset(); }} autoComplete="off" spellCheck={false} maxLength={300} />
            <Button loading={check.isPending} onClick={() => check.mutate()} disabled={!key && !hasKey}>Find my lines</Button>
          </div>
        </Field>
        <FormError error={check.error} />
        {lines && (
          <div className="form-grid">
            <Field label="Washing texts from">
              <select className="select" value={washing} onChange={(e) => setWashing(e.target.value)}>
                <option value="">The lighting line</option>
                {lines.map((l) => <option key={l.id} value={l.id}>{l.name} · {formatPhone(l.number)}</option>)}
              </select>
            </Field>
            <Field label="Lights texts from">
              <select className="select" value={lights} onChange={(e) => setLights(e.target.value)}>
                <option value="">The wash line</option>
                {lines.map((l) => <option key={l.id} value={l.id}>{l.name} · {formatPhone(l.number)}</option>)}
              </select>
            </Field>
          </div>
        )}
        {/* Set up already: the test numbers stay as they are, and change on their own card. */}
        {!state && (
          <Field label="Test numbers" hint="The only numbers the app texts or hears from. One per line, up to 10: your own cell, or a teammate's who agreed.">
            <textarea className="input" rows={3} value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="(470) 555-0101" />
          </Field>
        )}
        <FormError error={save.error} />
        <div className="row wrap" style={{ gap: 8 }}>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!lines && !hasKey}>Save</Button>
          {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        </div>
      </form>
    </section>
  );
}

function TestNumbersCard({ numbers, onChanged }: { numbers: string[]; onChanged: () => void }) {
  const [text, setText] = useState(numbersText(numbers));
  const save = useMutation({
    meta: { inline: true, success: "Test numbers saved" },
    mutationFn: () => api.put(`/apps/quo/test-numbers`, { test_numbers: text }),
    onSuccess: onChanged,
  });
  return (
    <section className="card card-pad stack-sm" aria-labelledby="quo-test-title">
      <h2 id="quo-test-title" className="section-title" style={{ fontSize: 16 }}>Test numbers</h2>
      <TestOnlyNote />
      <span className="muted small">The same test phone numbers as Settings → Sending: changing them here changes them there.</span>
      <textarea className="input" rows={3} aria-label="Test numbers" value={text} onChange={(e) => { setText(e.target.value); save.reset(); }} />
      <FormError error={save.error} />
      <div className="row"><Button loading={save.isPending} onClick={() => save.mutate()} disabled={text === numbersText(numbers)}>Save test numbers</Button></div>
    </section>
  );
}

function IncomingCard({ state, onChanged }: { state: QuoState; onChanged: () => void }) {
  const set = useMutation({
    meta: { inline: true, success: "Replies to your test numbers now come into Messages" },
    mutationFn: () => api.post(`/apps/quo/webhook`),
    onSuccess: onChanged,
  });
  return (
    <section className="card card-pad stack-sm" aria-labelledby="quo-incoming" style={{ gap: 10 }}>
      <h2 id="quo-incoming" className="section-title" style={{ fontSize: 16 }}>Replies</h2>
      {state.webhook_set ? (
        <div className="row" style={{ gap: 10 }}><Icon name="check" size={16} /><span className="grow">{state.test_only
          ? "Quo tells the app when a text comes in. While a brand is in test mode (Settings → Sending), only texts from your test numbers land in Messages; all others are dropped."
          : "Quo tells the app when a text comes in. Customers' texts land in Messages, on their client's timeline, or under Unknown numbers."}</span></div>
      ) : (
        <>
          <span className="muted small">
            For replies to show here, Quo has to tell the app when a text comes in. This adds a webhook named "Outdoor Expert app (test)" to your Quo workspace. Nothing changes in the Quo
            app, and while it's test only, texts from customers are dropped the moment they arrive.
          </span>
          {state.reachable ? (
            <div className="row"><Button variant="primary" loading={set.isPending} onClick={() => set.mutate()}>Send replies to the app</Button></div>
          ) : (
            <span className="small" style={{ color: "var(--warning)", fontWeight: 600 }}>Quo can only reach a public https address, and this app doesn't have one yet.</span>
          )}
          <FormError error={set.error} />
        </>
      )}
    </section>
  );
}

function PretendCard({ numbers }: { numbers: string[] }) {
  const [from, setFrom] = useState(numbers[0] ?? "");
  const [body, setBody] = useState("");
  const send = useMutation({
    meta: { inline: true, success: "Filed as a text that came in. See Messages." },
    mutationFn: () => api.post(`/apps/quo/pretend`, { from, body }),
    onSuccess: () => setBody(""),
  });
  if (!numbers.length) return null;
  return (
    <section className="card card-pad stack-sm" aria-labelledby="quo-pretend">
      <h2 id="quo-pretend" className="section-title" style={{ fontSize: 16 }}>Pretend a reply</h2>
      <span className="muted small">Files a text as if one of your test numbers sent it, so you can see what happens without a phone.</span>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
        <div className="form-grid">
          <Field label="From">
            <select className="select" value={from} onChange={(e) => setFrom(e.target.value)}>
              {numbers.map((n) => <option key={n} value={n}>{formatPhone(n)}</option>)}
            </select>
          </Field>
          <Field label="They texted">
            <input className="input" value={body} onChange={(e) => { setBody(e.target.value); send.reset(); }} maxLength={1600} placeholder="Yes, let's book it" />
          </Field>
        </div>
        <FormError error={send.error} />
        <div className="row"><Button type="submit" loading={send.isPending} disabled={!body.trim()}>File it</Button></div>
      </form>
    </section>
  );
}

interface HistoryCounts {
  conversations: number;
  messages: number;
  filed: number;
  already: number;
  unknown: number;
  unknown_numbers: number;
  skipped: number;
}
type Brand = "washing" | "lights";
interface HistoryResult {
  dry_run: boolean;
  more: boolean;
  cursor: unknown;
  lines: Partial<Record<Brand, HistoryCounts>>;
  note: string | null;
}
type Totals = Partial<Record<Brand, HistoryCounts>>;

const addCounts = (a: HistoryCounts | undefined, b: HistoryCounts): HistoryCounts =>
  a ? { conversations: a.conversations + b.conversations, messages: a.messages + b.messages, filed: a.filed + b.filed, already: a.already + b.already, unknown: a.unknown + b.unknown, unknown_numbers: a.unknown_numbers + b.unknown_numbers, skipped: a.skipped + b.skipped } : b;

const MONTHS = [1, 3, 6, 12, 18, 24];
const n = (x: number) => x.toLocaleString();

/** Where a stopped run got to, so "Carry on" picks it up there with the counts so far. */
interface Stopped { dryRun: boolean; months: number; cursor: unknown; totals: Totals }

/** Old texts from Quo onto the clients' timelines: a check first, then the real thing, each repeated until done (or picked up again after a stop). */
function HistoryCard({ state }: { state: QuoState }) {
  const session = useSession();
  const [months, setMonths] = useState(12);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [done, setDone] = useState<{ dry_run: boolean; note: string | null } | null>(null);
  // A check has gone all the way through for these months: "Bring them in" is open from then on.
  const [checked, setChecked] = useState(false);
  const [stopped, setStopped] = useState<Stopped | null>(null);
  const [presses, setPresses] = useState(0);
  const stop = useRef(false);
  const run = useMutation({
    meta: { inline: true },
    mutationFn: async ({ dryRun, resume }: { dryRun: boolean; resume?: Stopped }) => {
      stop.current = false;
      setDone(null);
      setStopped(null);
      setPresses(0);
      let cursor: unknown = resume?.cursor;
      let sum: Totals = resume?.totals ?? {};
      setTotals(sum);
      // At most 50 presses (about half an hour): a year of texts usually takes a few.
      for (let i = 0; i < 50; i++) {
        const res: HistoryResult = await api.post<HistoryResult>(`/apps/quo/history`, { months, dry_run: dryRun, ...(cursor ? { cursor } : {}) });
        const next: Totals = { ...sum };
        for (const brand of ["washing", "lights"] as const) if (res.lines[brand]) next[brand] = addCounts(next[brand], res.lines[brand]!);
        sum = next;
        setTotals(sum);
        setPresses(i + 1);
        cursor = res.cursor;
        if (!res.more) return { dry_run: dryRun, note: null };
        if (res.note || stop.current) {
          setStopped({ dryRun, months, cursor, totals: sum });
          return { dry_run: dryRun, note: res.note ?? "Stopped. Press \"Carry on\" to pick up where it stopped." };
        }
      }
      setStopped({ dryRun, months, cursor, totals: sum });
      return { dry_run: dryRun, note: "Stopped after a long run. Press \"Carry on\" to pick up where it stopped." };
    },
    onSuccess: (result) => {
      setDone(result);
      if (result.dry_run && !result.note) setChecked(true);
    },
  });
  if (!ADMINS.includes(session.role)) return null;
  const lineName = (brand: Brand) => state.lines[brand]?.name ?? (brand === "washing" ? "Wash line" : "Lighting line");
  const all = totals ? Object.values(totals).reduce<HistoryCounts | undefined>((a, b) => (b ? addCounts(a, b) : a), undefined) : undefined;
  const checking = run.isPending ? run.variables?.dryRun : done?.dry_run;
  const resumable = stopped && stopped.months === months ? stopped : null;
  return (
    <section className="card card-pad stack-sm" aria-labelledby="quo-history">
      <h2 id="quo-history" className="section-title" style={{ fontSize: 16 }}>Bring in past texts</h2>
      <span className="muted small">
        Copies your old Quo conversations onto each client's timeline in Messages, so you can see what was said before the app. It only reads from Quo: it never sends a text,
        never tells the team, and never starts a follow-up. Old texts don't show as waiting on a reply. Texts with numbers that aren't a client here (or one of their contacts)
        are skipped, and a number two clients share goes on the one added first. Pressing it again is safe: texts already in the app are skipped.
      </span>
      <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
        <Field label="How far back">
          <select className="select" value={months} onChange={(e) => { setMonths(Number(e.target.value)); setTotals(null); setDone(null); setChecked(false); setStopped(null); run.reset(); }} disabled={run.isPending}>
            {MONTHS.map((m) => <option key={m} value={m}>{m === 1 ? "The last month" : `The last ${m} months`}</option>)}
          </select>
        </Field>
        <Button loading={run.isPending && run.variables?.dryRun === true && !run.variables.resume} disabled={run.isPending} onClick={() => run.mutate({ dryRun: true })}>Check first</Button>
        <Button variant="primary" loading={run.isPending && run.variables?.dryRun === false && !run.variables.resume} disabled={run.isPending || !checked} onClick={() => run.mutate({ dryRun: false })}>Bring them in</Button>
        {resumable && !run.isPending && <Button onClick={() => run.mutate({ dryRun: resumable.dryRun, resume: resumable })}>Carry on</Button>}
        {run.isPending && <Button onClick={() => { stop.current = true; }}>Stop</Button>}
      </div>
      {!checked && !run.isPending && !resumable && <span className="muted small">Press "Check first" to see what would come in. Nothing is changed by a check.</span>}
      {run.isPending && <span className="small">{checking ? "Checking" : "Bringing in texts"}… {presses > 0 ? `${n(all?.messages ?? 0)} texts looked at so far.` : "This can take a minute."}</span>}
      {totals && all && (
        <div className="stack-sm" style={{ gap: 4 }}>
          {(["washing", "lights"] as const).map((brand) => totals[brand] && (
            <span key={brand} className="small">
              <strong>{lineName(brand)}</strong>: {n(totals[brand]!.messages)} texts in {n(totals[brand]!.conversations)} conversations.{" "}
              {checking ? `${n(totals[brand]!.filed)} would be added` : `${n(totals[brand]!.filed)} added`}, {n(totals[brand]!.already)} already in the app,{" "}
              {n(totals[brand]!.unknown)} from {n(totals[brand]!.unknown_numbers)} numbers that aren't clients{totals[brand]!.skipped ? `, ${n(totals[brand]!.skipped)} group or empty texts left out` : ""}.
            </span>
          ))}
          {done && !run.isPending && (
            <span className="small" style={{ fontWeight: 600 }}>
              {done.dry_run
                ? all.filed ? `Ready: ${n(all.filed)} texts would be added. Press "Bring them in" to add them.` : "Nothing new to bring in."
                : all.filed ? `Done: ${n(all.filed)} texts added to your clients' timelines.` : "Done: nothing new to bring in."}
            </span>
          )}
        </div>
      )}
      {done?.note && <span className="small" style={{ color: "var(--warning)", fontWeight: 600 }}>{done.note}</span>}
      <FormError error={run.error} />
    </section>
  );
}

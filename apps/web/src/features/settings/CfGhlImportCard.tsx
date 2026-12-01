/**
 * Settings → Your data: "Bring in Customer Factor + GoHighLevel" (routes/cfGhlImport.ts). Pick the
 * night's backup files (or their folder), see what would come in, then bring it in. And the nightly
 * import key the office Mac's script uses to do the same by itself every night.
 *
 * It's a mirror of CF and GHL to look at: nothing is texted or emailed to anyone, and the quotes it
 * brings can't be sent from here. GHL's deals come in as quotes of their own, so the sales numbers
 * match GHL's; the summary says what GHL's won deals since June 1, 2026 add up to, to check that.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatMoneyCents, timeAgo } from "@/lib/format";

/** The night's files, as run_backup.py saves them in ~/Business Backups/<date>/. */
const FILE_NAMES = [
  "cf-customers.csv", "cf-customers-jobs-estimates.csv", "cf-prospects.csv", "cf-customers-archived.csv", "cf-prospects-archived.csv",
  "ghl-contacts.json", "ghl-opportunities.json", "ghl-opportunities.csv",
];

interface Count { new: number; updated: number; unchanged?: number; failed?: number; linked?: number; closed?: number; moved?: number }
interface Result {
  dry_run: boolean;
  files: string[];
  /** The files a real import needs that didn't come: it won't bring anything in without them. */
  missing?: string[];
  ignored: string[];
  clients: Count;
  /** Quotes from Customer Factor's estimates. */
  quotes: Count;
  /** Quotes from GoHighLevel's deals (the sales numbers go by these from June 1, 2026). */
  deals?: Count;
  /** GoHighLevel's won deals since June 1, 2026, per brand, to check against GoHighLevel. */
  won_since_tracking?: Record<"washing" | "lights", { deals: number; value: number }>;
  jobs: Count;
  /** CF's jobs booked after today, on the schedule here: moved when CF moved them, called off ("closed") when CF no longer has them. */
  upcoming_jobs?: Count;
  requests: Count;
  left_out: { on_hold_job_rows: number; skipped_contacts: number; deals_without_a_client: number; open_deals_past_quote_sent: number; rows_without_an_id: number };
  mixed_status_quotes: number;
  problems: string[];
  seconds?: number;
}

const n = (x: number | undefined) => (x ?? 0).toLocaleString();

export function CfGhlImportCard() {
  const [files, setFiles] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Result | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);

  const read = async (list: FileList | null) => {
    const found: Record<string, string> = {};
    for (const file of Array.from(list ?? [])) {
      const name = file.name.toLowerCase();
      if (FILE_NAMES.includes(name)) found[name] = await file.text();
    }
    setFiles(found);
    setResult(null);
  };
  const run = useMutation({
    meta: { inline: true },
    mutationFn: (dryRun: boolean) => api.post<Result>("/import/cf-ghl", { files, dry_run: dryRun }),
    onSuccess: setResult,
  });
  const picked = Object.keys(files);

  return (
    <div className="card card-pad stack-sm" style={{ gap: 12 }}>
      <div className="stack-sm" style={{ gap: 2 }}>
        <strong>Bring in Customer Factor + GoHighLevel</strong>
        <span className="muted small">
          Your customers, prospects, estimates, past jobs and upcoming jobs (on the schedule, with no time set) from Customer Factor, and the leads and deals from GoHighLevel, from the night&apos;s backup files (Business Backups on the office Mac). It&apos;s a copy to look at: bringing it in again updates it, and nothing is texted or emailed to anyone.
        </span>
        <span className="muted small">
          Customer Factor and GoHighLevel stay the place to make changes. Each import puts the records it brought in back the way they are there, so an edit made here to one of them (its tags, notes, status, phone or sales stage) is undone the next night. Estimates brought in can&apos;t be sent or answered from here: copy one to a new quote to send it.
        </span>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <input ref={picker} type="file" multiple accept=".csv,.json" hidden onChange={(e) => void read(e.target.files)} />
        <input ref={folder} type="file" hidden onChange={(e) => void read(e.target.files)} {...{ webkitdirectory: "" }} />
        <Button icon="upload" onClick={() => picker.current?.click()}>Pick the files</Button>
        <Button variant="ghost" onClick={() => folder.current?.click()}>Pick the folder</Button>
      </div>
      {picked.length > 0 && (
        <>
          <span className="muted small">{picked.length} of {FILE_NAMES.length} files: {picked.join(", ")}</span>
          <div className="row wrap" style={{ gap: 8 }}>
            <Button loading={run.isPending && run.variables === true} onClick={() => run.mutate(true)}>Check what would come in</Button>
            {result?.dry_run && !result.missing?.length && (
              <Button variant="primary" loading={run.isPending && run.variables === false} onClick={() => run.mutate(false)}>Bring it in</Button>
            )}
          </div>
          {result?.dry_run && Boolean(result.missing?.length) && (
            <span className="small">
              To bring it in, pick a night&apos;s full set: {result.missing!.join(", ")} {result.missing!.length === 1 ? "is" : "are"} missing or empty. Without them people could look gone or come in twice.
            </span>
          )}
        </>
      )}
      {result && <Summary result={result} />}
      <FormError error={run.error} />
    </div>
  );
}

function Summary({ result }: { result: Result }) {
  const row = (label: string, c: Count) => (
    <tr>
      <td>{label}</td>
      <td>{n(c.new)}</td>
      <td>{n(c.updated)}</td>
      <td>{result.dry_run ? n(c.linked) : n(c.unchanged)}</td>
    </tr>
  );
  const out = result.left_out;
  return (
    <div className="stack-sm">
      <strong>{result.dry_run ? "What would come in" : `Brought in${result.seconds ? ` (${result.seconds} s)` : ""}`}</strong>
      <table className="table">
        <thead>
          <tr><th /><th>New</th><th>Updated</th><th>{result.dry_run ? "Linked to one here" : "Already up to date"}</th></tr>
        </thead>
        <tbody>
          {row("Clients", result.clients)}
          {row("Quotes (estimates)", result.quotes)}
          {result.deals && row("Deals (GoHighLevel)", result.deals)}
          {row("Completed jobs", result.jobs)}
          {result.upcoming_jobs && row("Upcoming jobs", result.upcoming_jobs)}
          {row("Leads", result.requests)}
        </tbody>
      </table>
      <span className="muted small">
        Not brought in: {n(out.on_hold_job_rows)} on-hold job lines with no date, {n(out.skipped_contacts)} GoHighLevel test or delete-me contacts,
        {" "}{n(out.deals_without_a_client)} deals of those contacts or of no contact{out.open_deals_past_quote_sent ? `, ${n(out.open_deals_past_quote_sent)} deals open in a closed stage but not marked won or lost` : ""}.
        {result.requests.closed ? ` ${n(result.requests.closed)} leads whose deal moved on were archived.` : ""}
        {result.deals?.closed ? ` ${n(result.deals.closed)} deals GoHighLevel no longer has were archived.` : ""}
        {result.upcoming_jobs?.moved ? ` ${n(result.upcoming_jobs.moved)} upcoming jobs moved to the day Customer Factor has now.` : ""}
        {result.upcoming_jobs?.closed ? ` ${n(result.upcoming_jobs.closed)} upcoming jobs Customer Factor no longer has were called off.` : ""}
      </span>
      {result.won_since_tracking && (
        <span className="muted small">
          Won in GoHighLevel since June 1, 2026: washing {n(result.won_since_tracking.washing.deals)} deals, {formatMoneyCents(result.won_since_tracking.washing.value)}; lights {n(result.won_since_tracking.lights.deals)} deals, {formatMoneyCents(result.won_since_tracking.lights.value)}. The sales board&apos;s Closed-Won shows the same for &quot;Since June 1, 2026&quot;.
        </span>
      )}
      {result.problems.length > 0 && (
        <details>
          <summary className="small">{result.problems.length} {result.problems.length === 1 ? "thing" : "things"} to look at</summary>
          <ul className="small">{result.problems.slice(0, 200).map((p) => <li key={p}>{p}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

interface ImportKey { hint: string; created_at: string; last_used_at: string | null }

/** The key the office Mac's nightly script brings the files in with: made here, shown once. */
export function ImportKeyCard() {
  const queryClient = useQueryClient();
  const key = useQuery({ queryKey: ["import-key"], queryFn: () => api.get<{ key: ImportKey | null }>("/import/cf-ghl/key"), meta: { silent: true } });
  const [shown, setShown] = useState<string | null>(null);
  const make = useMutation({
    mutationFn: () => api.post<{ key: string }>("/import/cf-ghl/key"),
    onSuccess: (data) => {
      setShown(data.key);
      void queryClient.invalidateQueries({ queryKey: ["import-key"] });
    },
  });
  const revoke = useMutation({
    mutationFn: () => api.delete("/import/cf-ghl/key"),
    onSuccess: () => {
      setShown(null);
      void queryClient.invalidateQueries({ queryKey: ["import-key"] });
    },
  });
  const k = key.data?.key;
  return (
    <div className="card card-pad stack-sm" style={{ gap: 12 }}>
      <div className="stack-sm" style={{ gap: 2 }}>
        <strong>Nightly import key</strong>
        <span className="muted small">
          Lets the office Mac bring in the night&apos;s Customer Factor + GoHighLevel backup by itself. It can only do that, only for this business. Put it in the Mac&apos;s Keychain (service oe-app-import, account live).
        </span>
      </div>
      {shown && (
        <div className="callout stack-sm" style={{ padding: "10px 12px" }}>
          <span className="small" style={{ fontWeight: 600 }}>Copy it now: it won&apos;t be shown again.</span>
          <code style={{ wordBreak: "break-all" }}>{shown}</code>
          <Button size="sm" icon="copy" onClick={() => copyText(shown, "Import key copied")} style={{ justifySelf: "start" }}>Copy</Button>
        </div>
      )}
      {k ? (
        <>
          <span className="small">
            Key ending {k.hint}, made {timeAgo(k.created_at)}. {k.last_used_at ? `Last used ${timeAgo(k.last_used_at)}.` : "Not used yet."}
          </span>
          <div className="row wrap" style={{ gap: 8 }}>
            <Button size="sm" variant="ghost" loading={make.isPending} onClick={async () => (await confirm({ title: "Make a new key?", body: "The old key stops working. Put the new one in the Mac's Keychain.", confirmLabel: "New key" })) && make.mutate()}>New key</Button>
            <Button size="sm" variant="ghost" loading={revoke.isPending} onClick={async () => (await confirm({ title: "Turn off the import key?", body: "The nightly import stops until you make a new key.", confirmLabel: "Turn off", danger: true })) && revoke.mutate()}>Turn off</Button>
          </div>
        </>
      ) : (
        key.isSuccess && <Button icon="lock" loading={make.isPending} onClick={() => make.mutate()} style={{ justifySelf: "start" }}>Make an import key</Button>
      )}
      <FormError error={make.error ?? revoke.error ?? key.error} />
    </div>
  );
}

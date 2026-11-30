/**
 * Settings → Your data → the setup file (core setupFile.ts, apps/api/src/routes/setupFile.ts): the
 * business's whole setup as one file, to copy it from the test site to the live site. Download it on
 * one, bring it in on the other: a preview first says, area by area, what will be added and what
 * updated, and nothing changes until Bring it in. Owners and admins who change the settings.
 *
 * No password, key or connection is in the file, nor Settings → Sending, the team, clients or any
 * record, and bringing it in sends nothing: new sequences and automations arrive turned off, ones
 * already on this site stay on or off as they are, and a late fee or self-sending payment invoices
 * are never switched on by a file.
 */
import { SETUP_FILE_MAX_BYTES, setupAreaLine, setupFileName, setupUnchanged, type SetupAreaReport, type SetupReport } from "@crewtavo/core/setupFile";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { downloadBlob } from "@/lib/csv";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

const NOT_SETUP = "That isn't a setup file. Choose the .json file made by Download setup file, under Settings → Your data on the other site.";

/** A chosen file, read: its contents as sent to the server, which checks everything else. Throws the words to show. */
export async function readSetupChoice(file: Pick<File, "size" | "text">): Promise<unknown> {
  if (file.size > SETUP_FILE_MAX_BYTES) throw new Error(`That file is too large. A setup file can be up to ${Math.round(SETUP_FILE_MAX_BYTES / 1024 / 1024)} MB.`);
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error(NOT_SETUP);
  }
}

/** Today in the business's time zone, for the file's name. */
const today = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export function SetupFileCard() {
  const { company } = useSession();
  const [bringing, setBringing] = useState(false);
  const download = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const blob = await api.blob("/setup-file");
      if (!blob) throw new Error("The setup couldn't be made. Try again.");
      downloadBlob(setupFileName(company.name, today(company.timezone)), blob);
    },
  });

  return (
    <div className="card card-pad stack-sm" style={{ gap: 12 }}>
      <div className="stack-sm" style={{ gap: 2 }}>
        <strong>Copy your setup to another site</strong>
        <span className="muted small">
          Everything you&apos;ve set up here, as one file: download it on this site and bring it in on the other, such as from your test site to your live site. No passwords or keys are in it, so none pass through anyone.
        </span>
      </div>
      <ul className="app-steps">
        <li><strong>In it</strong>: company details and settings, the logo, the Big Proposal for both brands with its pictures, the price list, custom fields, contract terms, document styles, quote templates, checklists, booking and website forms, sequences and automations.</li>
        <li><strong>Never in it</strong>: connected apps and their keys (email, Quo, Stripe, Square, Google, Railway), Settings → Sending, the team, clients and their records, and your next numbers.</li>
      </ul>
      <FormError error={download.error} />
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Button variant="primary" icon="download" loading={download.isPending} onClick={() => download.mutate()}>Download setup file</Button>
        <Button icon="upload" onClick={() => setBringing(true)}>Bring in setup file</Button>
      </div>
      {bringing && <BringInDialog onClose={() => setBringing(false)} />}
    </div>
  );
}

function BringInDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [file, setFile] = useState<{ name: string; body: unknown } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const preview = useMutation({ meta: { inline: true }, mutationFn: (body: unknown) => api.post<SetupReport>("/setup-file/preview", body) });
  const apply = useMutation({
    meta: { inline: true },
    mutationFn: (body: unknown) => api.post<SetupReport>("/setup-file/apply", body),
    // The company's settings, logo and name may have changed.
    onSuccess: () => session.refresh(),
  });

  const choose = async (list: FileList | null) => {
    const chosen = list?.[0];
    setFileError(null);
    preview.reset();
    if (!chosen) return;
    try {
      const body = await readSetupChoice(chosen);
      setFile({ name: chosen.name, body });
      preview.mutate(body);
    } catch (error) {
      setFile(null);
      setFileError(error instanceof Error ? error.message : String(error));
    }
  };

  const report = apply.data ?? preview.data;
  const nothing = preview.data ? setupUnchanged(preview.data) : false;
  return (
    <Dialog open onClose={onClose} title="Bring in a setup file" size="lg">
      <div className="dialog-body">
        {!report && (
          <>
            <label className="dropzone">
              <Icon name="upload" size={24} />
              <strong>{preview.isPending ? "Reading the file…" : "Choose the setup file"}</strong>
              <span className="small">The .json file made by Download setup file on the other site.</span>
              <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { void choose(e.target.files); e.target.value = ""; }} />
            </label>
            <span className="muted small">You&apos;ll see what it adds and changes here before anything is changed.</span>
          </>
        )}
        {report && (
          <>
            <p className="small" style={{ margin: 0 }}>
              {apply.data ? "Brought in" : "From"} <strong>{report.from.name}</strong>&apos;s setup{file ? <> ({file.name})</> : null}, made {formatDateTime(report.from.made_at)}.
            </p>
            {apply.data ? <Done report={apply.data} /> : nothing ? <Callout tone="good" title="Nothing to change">This site already has this setup.</Callout> : null}
            <div className="stack-sm" style={{ gap: 10 }}>
              {report.areas.filter(shown).map((a) => <AreaRow key={a.area} area={a} done={Boolean(apply.data)} />)}
            </div>
            {!apply.data && !nothing && (
              <Callout tone="info" title="What stays as it is">
                Things are matched by name: what&apos;s here and not in the file is kept, and bringing the same file in again adds nothing. Connected apps, Settings → Sending, the team, clients and records and your next numbers aren&apos;t touched, your business name stays, and nothing is sent to anyone. New sequences and automations arrive turned off; the ones already here stay on or off as they are. A late fee or payment invoices that send themselves are never switched on from a file.
              </Callout>
            )}
          </>
        )}
        <FormError error={fileError ?? preview.error ?? apply.error} />
        <div className="form-actions">
          {apply.data ? (
            <Button variant="primary" onClick={onClose}>Done</Button>
          ) : report ? (
            <>
              <Button onClick={() => { preview.reset(); setFile(null); }} disabled={apply.isPending}>Choose another file</Button>
              <Button variant="primary" icon="upload" loading={apply.isPending} disabled={nothing} onClick={() => file && apply.mutate(file.body)}>Bring it in</Button>
            </>
          ) : (
            <Button onClick={onClose}>Cancel</Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** An area with nothing in the file and nothing to say isn't worth a line. */
const shown = (a: SetupAreaReport) => a.added.length || a.changed.length || a.same || a.failed.length || a.notes.length;

function AreaRow({ area, done }: { area: SetupAreaReport; done: boolean }) {
  const names = [...area.added.map((n) => `${done ? "Added" : "Adds"}: ${n}`), ...area.changed.map((n) => `${done ? "Updated" : "Updates"}: ${n}`)];
  return (
    <div className="stack-sm" style={{ gap: 2 }}>
      <span><strong>{area.label}</strong>: <span className="muted">{setupAreaLine(area)}</span></span>
      {names.length > 0 && (
        <details className="small">
          <summary>{done ? "What changed" : "What will change"}</summary>
          <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
            {names.slice(0, 100).map((n) => <li key={n}>{n}</li>)}
            {names.length > 100 && <li>and {names.length - 100} more</li>}
          </ul>
        </details>
      )}
      {area.failed.length > 0 && (
        <ul className="small text-danger" style={{ margin: 0, paddingLeft: 20 }}>
          {area.failed.map((f) => <li key={f.name}>{f.name}: {f.error}</li>)}
        </ul>
      )}
      {area.notes.map((n) => <span key={n} className="muted small">{n}</span>)}
    </div>
  );
}

function Done({ report }: { report: SetupReport }) {
  const failed = report.areas.reduce((n, a) => n + a.failed.length, 0);
  const changed = report.areas.reduce((n, a) => n + a.added.length + a.changed.length, 0);
  return failed ? (
    <Callout tone="warning" title={`Brought in, but ${failed === 1 ? "1 thing" : `${failed} things`} couldn't be`}>The reasons are below. Fix them on the other site and bring the file in again: what's already here won't be added twice.</Callout>
  ) : (
    <Callout tone="good" title={changed ? "Your setup is here" : "Nothing needed changing"}>Nothing was sent to anyone. New sequences and automations are turned off: turn on the ones you want when you&apos;re ready.</Callout>
  );
}

function Callout({ tone, title, children }: { tone: "good" | "info" | "warning"; title: string; children: ReactNode }) {
  return (
    <div className={tone === "good" ? "callout callout-good" : tone === "warning" ? "callout callout-warning" : "callout"}>
      <Icon name={tone === "good" ? "check" : "info"} size={20} />
      <div className="grow small" style={{ fontWeight: 400 }}>
        <div>{title}</div>
        {children}
      </div>
    </div>
  );
}

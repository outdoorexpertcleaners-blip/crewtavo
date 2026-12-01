/**
 * Online booking: "Leads from Facebook (Zapier)" (routes/leadsInbound.ts). A Zap sends each new
 * Facebook Lead Ads lead to the app with this key, and it comes in as a request in the brand's
 * Inbound stage, like a website request. Made like the nightly import and backup keys
 * (settings/BackupKeyCard): shown once, only its hash kept. The owners' and admins'.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { timeAgo } from "@/lib/format";

interface LeadKey { hint: string; created_at: string; last_used_at: string | null }

/** The fields a Zap sends, and what each is for. */
const FIELDS: Array<[string, string]> = [
  ["brand", "washing or lights (required: one Zap per brand, typed in, not mapped)"],
  ["first_name, last_name", "or full_name"],
  ["phone, email", "at least one"],
  ["street, city, zip", "the address, when the form asks"],
  ["services", "what they want done"],
  ["message", "anything else they wrote"],
  ["campaign, ad_set, ad, form", "Facebook's campaign, ad set, ad and form names"],
  ["external_id", "Facebook's lead ID, so a lead sent twice comes in once"],
  ["source", "Facebook unless you set it (Instagram, say)"],
];

export function LeadKeyCard() {
  const queryClient = useQueryClient();
  const key = useQuery({ queryKey: ["lead-key"], queryFn: () => api.get<{ key: LeadKey | null }>("/leads/key"), meta: { silent: true } });
  const [shown, setShown] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const make = useMutation({
    mutationFn: () => api.post<{ key: string }>("/leads/key"),
    onSuccess: (data) => {
      setShown(data.key);
      void queryClient.invalidateQueries({ queryKey: ["lead-key"] });
    },
  });
  const revoke = useMutation({
    mutationFn: () => api.delete("/leads/key"),
    onSuccess: () => {
      setShown(null);
      void queryClient.invalidateQueries({ queryKey: ["lead-key"] });
    },
  });
  const k = key.data?.key;
  const address = `${window.location.origin}/api/leads/inbound`;
  return (
    <div className="card card-pad stack-sm" style={{ gap: 12 }}>
      <div className="stack-sm" style={{ gap: 2 }}>
        <strong>Leads from Facebook (Zapier)</strong>
        <span className="muted small">
          A key for Zapier to send each new Facebook Lead Ads lead here. It comes in like a website request: the client is found by phone, then email, or added as a new lead, and a request goes in the brand&apos;s Inbound stage. The office is told the usual way. The key can only add leads: it can&apos;t read anything.
        </span>
      </div>
      {shown && (
        <div className="callout stack-sm" style={{ padding: "10px 12px" }}>
          <span className="small" style={{ fontWeight: 600 }}>Copy it now: it won&apos;t be shown again. Paste it into the Zap&apos;s Authorization header.</span>
          <code style={{ wordBreak: "break-all" }}>{shown}</code>
          <Button size="sm" icon="copy" onClick={() => copyText(shown, "Lead key copied")} style={{ justifySelf: "start" }}>Copy</Button>
        </div>
      )}
      {k ? (
        <>
          <span className="small">
            Key ending {k.hint}, made {timeAgo(k.created_at)}. {k.last_used_at ? `Last lead ${timeAgo(k.last_used_at)}.` : "No leads yet."}
          </span>
          <div className="row wrap" style={{ gap: 8 }}>
            <Button size="sm" variant="ghost" loading={make.isPending} onClick={async () => (await confirm({ title: "Make a new key?", body: "The old key stops working. Put the new one in each Zap.", confirmLabel: "New key" })) && make.mutate()}>New key</Button>
            <Button size="sm" variant="ghost" loading={revoke.isPending} onClick={async () => (await confirm({ title: "Turn off the lead key?", body: "Zapier's leads stop coming in until you make a new key.", confirmLabel: "Turn off", danger: true })) && revoke.mutate()}>Turn off</Button>
          </div>
        </>
      ) : (
        key.isSuccess && <Button icon="lock" loading={make.isPending} onClick={() => make.mutate()} style={{ justifySelf: "start" }}>Make a lead key</Button>
      )}
      <button type="button" className="btn btn-sm btn-ghost" style={{ justifySelf: "start" }} aria-expanded={help} onClick={() => setHelp(!help)}>
        How to connect Facebook Lead Ads with Zapier
      </button>
      {help && (
        <div className="stack-sm small">
          <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>
            <li>In Zapier, make a Zap. Trigger: <strong>Facebook Lead Ads</strong>, event <strong>New Lead</strong>. Pick the page and the lead form.</li>
            <li>Action: <strong>Webhooks by Zapier</strong>, event <strong>POST</strong>.</li>
            <li>URL: <code className="code-pill">{address}</code> <Button size="sm" variant="ghost" icon="copy" aria-label="Copy the address" onClick={() => copyText(address, "Address copied")} /></li>
            <li>Payload type: <strong>json</strong>. Under Data, add the fields below and map each to the lead&apos;s answer.</li>
            <li>Headers: <code className="code-pill">Authorization</code> with the value <code className="code-pill">Bearer </code> followed by the key.</li>
            <li>Make one Zap per brand, with <code className="code-pill">brand</code> typed in as <strong>washing</strong> or <strong>lights</strong>. Test it, then turn it on.</li>
          </ol>
          <ul style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 4 }}>
            {FIELDS.map(([name, what]) => <li key={name}><code>{name}</code>: <span className="muted">{what}</span></li>)}
          </ul>
          <span className="muted">Any other field you add comes along on the request under its own name.</span>
        </div>
      )}
      <FormError error={make.error ?? revoke.error ?? key.error} />
    </div>
  );
}

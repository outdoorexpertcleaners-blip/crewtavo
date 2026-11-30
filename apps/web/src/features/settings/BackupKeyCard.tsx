/**
 * Settings → Your data: "Nightly backup key" (routes/backupKey.ts). The office Mac's nightly script
 * (app_backup.py) uses it to copy the newest database backup and the business's photos and files
 * off the app, so a copy lives somewhere the app's hosting doesn't. Made like the import key
 * (ImportKeyCard): the owner's alone, shown once.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { timeAgo } from "@/lib/format";

interface BackupKey { hint: string; created_at: string; last_used_at: string | null }

export function BackupKeyCard() {
  const queryClient = useQueryClient();
  const key = useQuery({ queryKey: ["backup-key"], queryFn: () => api.get<{ key: BackupKey | null }>("/backup-key"), meta: { silent: true } });
  const [shown, setShown] = useState<string | null>(null);
  const make = useMutation({
    mutationFn: () => api.post<{ key: string }>("/backup-key"),
    onSuccess: (data) => {
      setShown(data.key);
      void queryClient.invalidateQueries({ queryKey: ["backup-key"] });
    },
  });
  const revoke = useMutation({
    mutationFn: () => api.delete("/backup-key"),
    onSuccess: () => {
      setShown(null);
      void queryClient.invalidateQueries({ queryKey: ["backup-key"] });
    },
  });
  const k = key.data?.key;
  return (
    <div className="card card-pad stack-sm" style={{ gap: 12 }}>
      <div className="stack-sm" style={{ gap: 2 }}>
        <strong>Nightly backup key</strong>
        <span className="muted small">
          Lets the office Mac copy the newest database backup and your photos and files every night, so there&apos;s a copy away from where the app runs. It can only download them: it can&apos;t sign in, change anything or bring anything in. The photos and files are only this business&apos;s, but the database backup is the whole app&apos;s, so it holds every business that uses this app. Put it in the Mac&apos;s Keychain (service oe-app-backup, account live).
        </span>
        <span className="muted small">
          Anyone with this key can download everything the business keeps here, so keep it only in the Keychain. Turn it off here if the Mac is lost.
        </span>
      </div>
      {shown && (
        <div className="callout stack-sm" style={{ padding: "10px 12px" }}>
          <span className="small" style={{ fontWeight: 600 }}>Copy it now: it won&apos;t be shown again.</span>
          <code style={{ wordBreak: "break-all" }}>{shown}</code>
          <Button size="sm" icon="copy" onClick={() => copyText(shown, "Backup key copied")} style={{ justifySelf: "start" }}>Copy</Button>
        </div>
      )}
      {k ? (
        <>
          <span className="small">
            Key ending {k.hint}, made {timeAgo(k.created_at)}. {k.last_used_at ? `Last used ${timeAgo(k.last_used_at)}.` : "Not used yet."}
          </span>
          <div className="row wrap" style={{ gap: 8 }}>
            <Button size="sm" variant="ghost" loading={make.isPending} onClick={async () => (await confirm({ title: "Make a new key?", body: "The old key stops working. Put the new one in the Mac's Keychain.", confirmLabel: "New key" })) && make.mutate()}>New key</Button>
            <Button size="sm" variant="ghost" loading={revoke.isPending} onClick={async () => (await confirm({ title: "Turn off the backup key?", body: "The Mac stops copying your backups and files until you make a new key.", confirmLabel: "Turn off", danger: true })) && revoke.mutate()}>Turn off</Button>
          </div>
        </>
      ) : (
        key.isSuccess && <Button icon="lock" loading={make.isPending} onClick={() => make.mutate()} style={{ justifySelf: "start" }}>Make a backup key</Button>
      )}
      <FormError error={make.error ?? revoke.error ?? key.error} />
    </div>
  );
}

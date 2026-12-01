/**
 * The nightly backup key: the office Mac keeps an off-site copy of the business's own data with it,
 * without the owner's password (Settings → Your data → Nightly backup key; the Mac's side is
 * scripts/office-mac/app_backup.py). Made like the nightly import key (routes/cfGhlImport.ts), in a
 * table of its own (backup_keys, 202612010002001_backup_keys.sql), so neither key opens the other's
 * routes.
 *
 *   GET    /api/backup-key                      whether the business has one, its last 4 characters, when it was last used
 *   POST   /api/backup-key                      a new key (any old one stops working), shown this once
 *   DELETE /api/backup-key                      turns the key off
 *
 * With the key ("Authorization: Bearer oeb_…"), and nothing else:
 *   GET    /api/off-site/backups                the good database backups, newest first
 *   GET    /api/off-site/backups/latest         the newest good backup, as a file (streamed)
 *   GET    /api/off-site/backups/:id            that backup, as a file
 *   GET    /api/off-site/files?after=&limit=    the business's stored files (photos, documents,
 *                                               proposal pictures…): path, size, MD5 and when it
 *                                               last changed, by path, a page at a time
 *   GET    /api/off-site/files/download?path=   one of those files, streamed
 *   GET    /api/off-site/review-credits?from=&to=
 *                                               who earned the reviews from one day to another
 *                                               (YYYY-MM-DD, the company's days, both included):
 *                                               per team member their name, first name, email,
 *                                               how many, and each review's date, stars, the
 *                                               customer's first name only and where it was left.
 *                                               For Claude to fill in the Reviews boxes of the
 *                                               owner's payroll page each pay period
 *                                               (services/reviewCredits.ts).
 *
 * A database backup holds everything (every client, the team's pay, sign-ins, and every business on
 * the app, as the owner's own download does; only the stored files are the key's business's alone),
 * which is why the owner's own downloads ask for their password (routes/backups.ts). The key stands
 * in for that password on the Mac, so it's the owner's alone to make or turn off, making one is on
 * record and on every owner's bell, it's shown once and only its SHA-256 hash is kept, and it only
 * reads: it lists and downloads, and changes nothing but the time it was last used. A key's downloads go in the
 * activity quietly (a bell every night would teach owners to ignore the bell).
 */
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { isIsoDate } from "@crewtavo/core/time";
import { z } from "zod";
import type { AppEnv } from "../env";
import { bearerToken, requireCompany, requireUser } from "../lib/auth";
import { runInBackground } from "../lib/background";
import { toBase64Url } from "../lib/crypto";
import { dbError, HttpError } from "../lib/http";
import { allow } from "../lib/limit";
import { sha256Hex } from "../lib/recovery";
import { adminClient } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import { backupFileName, backupStatus, listBackups, openBackup } from "../services/backups";
import { reviewCreditsFor } from "../services/reviewCredits";
import { tellOwners } from "./apps";

export const backupKey = new Hono<AppEnv>();

/** What a backup key starts with, so it's told from an import key or a sign-in at a glance. */
export const BACKUP_KEY_PREFIX = "oeb_";
/** Wrong keys an address may try in an hour. A right key is never held up by this. */
const WRONG_KEYS_PER_HOUR = 30;
/** Whole-database downloads a business may make in an hour: the nightly one, and a few tries. */
const BACKUP_DOWNLOADS_PER_HOUR = 6;
/** File downloads a business may make in an hour. A first night with more carries on the next night. */
const FILE_DOWNLOADS_PER_HOUR = 10_000;
/** Review-credit reads a business may make in an hour: one a pay period, and plenty of tries. */
const REVIEW_READS_PER_HOUR = 60;
/** The longest span of days the review-credit read covers at once (a pay period is 14). */
const REVIEW_RANGE_DAYS = 92;
/** Files listed at once, at most. */
const FILES_PAGE = 1000;
const FILES_PAGE_MAX = 5000;

const isBackupKey = (token: string | null): token is string => Boolean(token?.startsWith(BACKUP_KEY_PREFIX));

/**
 * Only the business's backup key: a sign-in, an import key or a wrong key is refused here, and the
 * key is never accepted anywhere else (every other route wants a sign-in, which it isn't).
 */
const withBackupKey = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!isBackupKey(token)) throw new HttpError(401, "This needs the business's nightly backup key. Make one in Settings → Your data.");
  const admin = adminClient(c.env);
  const { data, error } = await admin.from("backup_keys").select("id, company_id").eq("key_hash", await sha256Hex(token)).maybeSingle();
  if (error) throw dbError(error);
  if (!data) {
    // The address as the app counts visitors (lib/visitor.ts), not a header the caller could make up.
    if (!(await allow(c.env, `backup-key:${clientIp(c)}`, WRONG_KEYS_PER_HOUR, 3600))) throw new HttpError(429, "Too many tries. Wait an hour and try again.");
    throw new HttpError(401, "That backup key isn't right, or it was turned off. Make a new one in Settings → Your data.");
  }
  c.set("companyId", data.company_id);
  c.set("userId", "");
  c.set("backupKeyId", data.id);
  await next();
});

/** Notes that the key was used: the time on the card, and a quiet line in the activity for a download. */
async function used(c: Context<AppEnv>, summary?: string) {
  const admin = adminClient(c.env);
  await admin.from("backup_keys").update({ last_used_at: new Date().toISOString() }).eq("id", c.var.backupKeyId!);
  if (summary) {
    const { error } = await admin.from("activity").insert({ company_id: c.var.companyId, actor_id: null, verb: "backup.copied", subject_type: "app", summary });
    if (error) console.error("Couldn't record a backup copy", c.var.companyId, error.message);
  }
}

// ---------------------------------------------------------------------------------------------
// Database backups, with the key
// ---------------------------------------------------------------------------------------------

/** The good backups, newest first, as the Mac needs them. */
async function goodBackups(c: Context<AppEnv>) {
  const admin = adminClient(c.env);
  const status = await backupStatus(c.env, admin);
  if (!status.available) throw new HttpError(409, status.unavailable ?? "This app doesn't make database backups.");
  return (await listBackups(admin))
    .filter((b) => b.status === "ok" && b.bytes)
    .map((b) => ({ id: b.id, kind: b.kind, started_at: b.startedAt, finished_at: b.finishedAt, bytes: b.bytes!, name: backupFileName(b.startedAt) }));
}

backupKey.get("/off-site/backups", withBackupKey, async (c) => {
  const backups = await goodBackups(c);
  await used(c);
  return c.json({ backups });
});

backupKey.get("/off-site/backups/:id", withBackupKey, async (c) => {
  const which = c.req.param("id");
  if (which !== "latest" && !z.uuid().safeParse(which).success) throw new HttpError(404, "That backup isn't there any more.");
  const list = await goodBackups(c);
  const chosen = which === "latest" ? list[0] : list.find((b) => b.id === which);
  if (!chosen) throw new HttpError(404, which === "latest" ? "There's no good backup yet. The first is made after 2 in the morning." : "That backup isn't there any more.");
  if (!(await allow(c.env, `backup-key-download:${c.var.companyId}`, BACKUP_DOWNLOADS_PER_HOUR, 3600))) {
    throw new HttpError(429, "That's a lot of backup downloads this hour. Wait a while and try again.");
  }
  const file = await openBackup(c.env, adminClient(c.env), chosen.id);
  runInBackground(c, used(c, `The office Mac copied a database backup (${file.name}) with the nightly backup key`));
  return new Response(file.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${file.name}"`,
      "Content-Length": String(file.bytes),
      "Cache-Control": "no-store",
      "X-Backup-Id": chosen.id,
      "X-Backup-Bytes": String(file.bytes),
    },
  });
});

// ---------------------------------------------------------------------------------------------
// Stored files, with the key
// ---------------------------------------------------------------------------------------------

/**
 * A stored file's path, if it's this business's: under its own folder of the files bucket, with no
 * empty or "." / ".." parts, so a path can't reach another business's files or anything else.
 * Storage's client puts the path into the download's URL as it is, without escaping it, and a URL
 * folds an encoded "%2e%2e" into ".." on the way; so a "%" (and "?" or "#", which would end the
 * path there) is refused too. Storage doesn't allow "%" or "#" in a file's name, and a "?" in one
 * couldn't be downloaded this way anyway, so no real file is turned away. The download also only
 * fetches a name that's really there (backup_file_object).
 */
export function businessFilePath(companyId: string, path: string | undefined): string | null {
  if (!path || path.length > 1024 || !path.startsWith(`${companyId}/`)) return null;
  const parts = path.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || /[\\%?#\u0000-\u001f\u007f]/.test(p))) return null;
  return path;
}

backupKey.get("/off-site/files", withBackupKey, async (c) => {
  const after = c.req.query("after") ?? "";
  if (after.length > 1024) throw new HttpError(400, "That's not a file's path.");
  const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "", 10) || FILES_PAGE, 1), FILES_PAGE_MAX);
  const { data, error } = await adminClient(c.env).rpc("backup_file_list", { p_company: c.var.companyId, p_after: after, p_limit: limit });
  if (error) throw dbError(error);
  const files = ((data ?? []) as Array<{ name: string; bytes: number | string | null; etag: string | null; updated_at: string }>).map((f) => ({
    path: f.name,
    bytes: Number(f.bytes ?? 0),
    // Storage's ETag is the file's MD5 (a 32-character hex), except for a file uploaded in parts.
    md5: f.etag && /^[0-9a-f]{32}$/i.test(f.etag) ? f.etag.toLowerCase() : null,
    etag: f.etag,
    updated_at: f.updated_at,
  }));
  if (!after) await used(c);
  return c.json({ files, next: files.length === limit ? files[files.length - 1]!.path : null });
});

backupKey.get("/off-site/files/download", withBackupKey, async (c) => {
  const path = businessFilePath(c.var.companyId, c.req.query("path"));
  if (!path) throw new HttpError(404, "That file isn't there.");
  if (!(await allow(c.env, `backup-key-files:${c.var.companyId}`, FILE_DOWNLOADS_PER_HOUR, 3600))) {
    throw new HttpError(429, "That's a lot of files this hour. The rest come next time.");
  }
  const admin = adminClient(c.env);
  // Only a name that's really one of the business's stored files is fetched, exactly as listed.
  const found = await admin.rpc("backup_file_object", { p_company: c.var.companyId, p_name: path });
  if (found.error) throw dbError(found.error);
  const row = (found.data ?? [])[0] as { name: string } | undefined;
  if (!row || row.name !== path) throw new HttpError(404, "That file isn't there.");
  const { data, error } = await admin.storage.from("files").download(row.name).asStream();
  if (error || !data) throw new HttpError(404, "That file isn't there.");
  return new Response(data, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
});

// ---------------------------------------------------------------------------------------------
// Who earned the reviews, with the key (for payroll)
// ---------------------------------------------------------------------------------------------

backupKey.get("/off-site/review-credits", withBackupKey, async (c) => {
  const from = c.req.query("from") ?? "";
  const to = c.req.query("to") ?? "";
  if (!isIsoDate(from) || !isIsoDate(to)) throw new HttpError(400, "Give from and to as dates, like ?from=2026-11-30&to=2026-12-13.");
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  if (days < 0) throw new HttpError(400, "The from date has to be on or before the to date.");
  if (days >= REVIEW_RANGE_DAYS) throw new HttpError(400, `Ask for at most ${REVIEW_RANGE_DAYS} days at a time.`);
  if (!(await allow(c.env, `backup-key-reviews:${c.var.companyId}`, REVIEW_READS_PER_HOUR, 3600))) throw new HttpError(429, "That's a lot of review reads this hour. Wait a while and try again.");
  const report = await reviewCreditsFor(adminClient(c.env), c.var.companyId, from, to);
  await used(c);
  return c.json(report);
});

// ---------------------------------------------------------------------------------------------
// The key itself (the owner's)
// ---------------------------------------------------------------------------------------------

const OWNER = ["owner"] as const;

backupKey.get("/backup-key", requireUser, requireCompany(OWNER), async (c) => {
  const { data, error } = await adminClient(c.env).from("backup_keys").select("hint, created_at, last_used_at").eq("company_id", c.var.companyId).maybeSingle();
  if (error) throw dbError(error);
  return c.json({ key: data ? { hint: data.hint, created_at: data.created_at, last_used_at: data.last_used_at } : null });
});

backupKey.post("/backup-key", requireUser, requireCompany(OWNER), async (c) => {
  const key = BACKUP_KEY_PREFIX + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const row = { company_id: c.var.companyId, key_hash: await sha256Hex(key), hint: key.slice(-4), created_by: c.var.userId, created_at: new Date().toISOString(), last_used_at: null };
  const { error } = await adminClient(c.env).from("backup_keys").upsert(row, { onConflict: "company_id" });
  if (error) throw dbError(error);
  // A key that can download everything: on record, and on every owner's bell.
  runInBackground(
    c,
    tellOwners(c, {
      verb: "backup_key.created",
      summary: "A nightly backup key was made",
      title: "A nightly backup key was made",
      body: "Someone signed in as an owner made a key that can download the business's backups and files. If this wasn't you, turn it off in Settings → Your data and change your password.",
      link: "/settings?tab=data",
    }),
  );
  return c.json({ key, hint: row.hint, created_at: row.created_at }, 201);
});

backupKey.delete("/backup-key", requireUser, requireCompany(OWNER), async (c) => {
  const { error } = await adminClient(c.env).from("backup_keys").delete().eq("company_id", c.var.companyId);
  if (error) throw dbError(error);
  return c.json({ ok: true });
});

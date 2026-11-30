/**
 * The nightly backup key (routes/backupKey.ts): what it opens (the business's database backups, to
 * list and download, and its stored files, to list and download) and nothing else; that an import
 * key, a sign-in or a turned-off key can't use those routes; that a file can only be one of the key's
 * own business's; and the owner's side: made, shown once, kept only as a hash, on every owner's
 * bell, turned off. The database is in memory (fixtures/memoryDb.ts) and the backups themselves
 * (services/backups.ts, tested in backups.test.ts) are stood in for. Every name here is made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/lib/recovery";
import { businessFilePath } from "../src/routes/backupKey";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, who: { sub: "viewer" } as Record<string, unknown>, available: true, opened: [] as string[] }));
vi.mock("../src/lib/supabase", async () => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { adminClient: () => memoryClient(() => world.db), userClient: () => memoryClient(() => world.db, () => world.who), publishableKey: () => "key" };
});
const DUMP = new TextEncoder().encode("PGDMP-pretend-backup");
vi.mock("../src/services/backups", async (original) => ({
  ...(await original<typeof import("../src/services/backups")>()),
  backupStatus: async () => (world.available
    ? { available: true, unavailable: null, running: false, lastGoodAt: null, lastRun: null, warning: null }
    : { available: false, unavailable: "This one uses another database, so back it up there.", running: false, lastGoodAt: null, lastRun: null, warning: null }),
  listBackups: async () => [
    { id: "00000000-0000-4000-9000-000000000003", kind: "nightly", status: "running", startedAt: "2026-11-30T07:05:00Z", finishedAt: null, bytes: null, error: null },
    { id: "00000000-0000-4000-9000-000000000002", kind: "nightly", status: "ok", startedAt: "2026-11-29T07:05:00Z", finishedAt: "2026-11-29T07:05:04Z", bytes: DUMP.byteLength, error: null },
    { id: "00000000-0000-4000-9000-000000000001", kind: "manual", status: "ok", startedAt: "2026-11-28T15:00:00Z", finishedAt: "2026-11-28T15:00:03Z", bytes: DUMP.byteLength, error: null },
  ],
  openBackup: async (_env: unknown, _admin: unknown, id: string) => {
    world.opened.push(id);
    return { name: `crewtavo-backup-${id.slice(-1)}.dump`, bytes: DUMP.byteLength, body: new Blob([DUMP]).stream() };
  },
}));
const { app } = await import("../src/app");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;
const CO = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const BACKUP_KEY = "oeb_backupkeybackupkeybackupkeybackupkey12";
const IMPORT_KEY = "oei_importkeyimportkeyimportkeyimportkey12";

function seed(role = "owner") {
  world.who = { sub: "viewer" };
  world.available = true;
  world.opened = [];
  world.db = memoryDb({
    memberships: [
      { company_id: CO, user_id: "viewer", active: true, role, role_id: null, subcontractor_id: null },
      { company_id: CO, user_id: "other-owner", active: true, role: "owner", role_id: null, subcontractor_id: null },
    ],
    companies: [{ id: CO, timezone: "America/New_York", settings: {} }, { id: OTHER, timezone: "America/New_York", settings: {} }],
    backup_keys: [], import_keys: [], activity: [], notifications: [],
    clients: [], services: [], quotes: [], jobs: [], requests: [],
  });
  world.db.files[`${CO}/visits/v1/a.jpg`] = new TextEncoder().encode("a photo");
  world.db.files[`${OTHER}/visits/v9/theirs.jpg`] = new TextEncoder().encode("another business's photo");
  world.db.rpc.backup_file_list = (args) => {
    const all = Object.entries(world.db.files)
      .filter(([name]) => name.startsWith(`${args.p_company}/`) && name > String(args.p_after ?? ""))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, bytes]) => ({ name, bytes: bytes.byteLength, etag: "0123456789ABCDEF0123456789abcdef", updated_at: "2026-11-29T12:00:00Z" }));
    return all.slice(0, Number(args.p_limit));
  };
  // As the database: a business's own file, by its exact name, or nothing (backup_keys_test.sql).
  world.db.rpc.backup_file_object = (args) => {
    const name = String(args.p_name);
    const file = world.db.files[name];
    return file && name.startsWith(`${args.p_company}/`) ? [{ name, bytes: file.byteLength }] : [];
  };
  world.db.rpc.import_cf_ghl = () => {
    throw new Error("nothing should be imported");
  };
}
beforeEach(() => seed());

async function withBackupKey(companyId = CO) {
  world.db.tables.backup_keys!.push({ id: "bkey-1", company_id: companyId, key_hash: await sha256Hex(BACKUP_KEY), hint: BACKUP_KEY.slice(-4), last_used_at: null });
}
async function withImportKey(companyId = CO) {
  world.db.tables.import_keys!.push({ id: "ikey-1", company_id: companyId, key_hash: await sha256Hex(IMPORT_KEY), hint: IMPORT_KEY.slice(-4), last_used_at: null });
}

const call = (path: string, auth: string, init: { method?: string; body?: unknown } = {}) =>
  app.request(path, {
    method: init.method ?? "GET",
    headers: { Authorization: auth, "X-Company-Id": CO, "Content-Type": "application/json" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  }, env);
/** As the key: no sign-in behind it, so a route that wants one finds nobody. */
const asKey = (path: string, key = BACKUP_KEY, init: { method?: string; body?: unknown } = {}) => {
  world.who = {};
  return call(path, `Bearer ${key}`, init);
};

describe("with the backup key", () => {
  it("lists the good backups, newest first, with their file names", async () => {
    await withBackupKey();
    const res = await asKey("/api/off-site/backups");
    expect(res.status).toBe(200);
    const { backups } = await res.json();
    expect(backups.map((b: Row) => b.id)).toEqual(["00000000-0000-4000-9000-000000000002", "00000000-0000-4000-9000-000000000001"]);
    expect(backups[0]).toMatchObject({ bytes: DUMP.byteLength, name: "crewtavo-backup-20261129-0705.dump" });
    expect(world.db.tables.backup_keys![0]!.last_used_at).toBeTruthy();
  });

  it("downloads the newest, or a named one, and notes it in the activity", async () => {
    await withBackupKey();
    const res = await asKey("/api/off-site/backups/latest");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("crewtavo-backup-2.dump");
    expect(res.headers.get("x-backup-bytes")).toBe(String(DUMP.byteLength));
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(DUMP);
    const named = await asKey("/api/off-site/backups/00000000-0000-4000-9000-000000000001");
    expect(named.status).toBe(200);
    await named.arrayBuffer();
    expect(world.opened).toEqual(["00000000-0000-4000-9000-000000000002", "00000000-0000-4000-9000-000000000001"]);
    await vi.waitFor(() => expect(world.db.tables.activity).toHaveLength(2));
    expect(world.db.tables.activity![0]).toMatchObject({ company_id: CO, actor_id: null, verb: "backup.copied" });
    // Quietly: nobody's bell rings every night.
    expect(world.db.tables.notifications).toEqual([]);
  });

  it("won't download one that isn't good, or isn't there", async () => {
    await withBackupKey();
    for (const id of ["00000000-0000-4000-9000-000000000003", "00000000-0000-4000-9000-0000000000ff", "not-an-id"]) {
      expect((await asKey(`/api/off-site/backups/${id}`)).status, id).toBe(404);
    }
    expect(world.opened).toEqual([]);
  });

  it("says why where the app makes no backups", async () => {
    await withBackupKey();
    world.available = false;
    const res = await asKey("/api/off-site/backups/latest");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("another database");
  });

  it("lists the business's stored files a page at a time, with their MD5", async () => {
    await withBackupKey();
    world.db.files[`${CO}/plans/p1/plan.pdf`] = new TextEncoder().encode("a plan");
    const first = await (await asKey("/api/off-site/files?limit=1")).json();
    expect(first.files).toEqual([{ path: `${CO}/plans/p1/plan.pdf`, bytes: 6, md5: "0123456789abcdef0123456789abcdef", etag: "0123456789ABCDEF0123456789abcdef", updated_at: "2026-11-29T12:00:00Z" }]);
    expect(first.next).toBe(`${CO}/plans/p1/plan.pdf`);
    const second = await (await asKey(`/api/off-site/files?limit=1&after=${encodeURIComponent(first.next)}`)).json();
    expect(second.files.map((f: Row) => f.path)).toEqual([`${CO}/visits/v1/a.jpg`]);
    const rest = await (await asKey(`/api/off-site/files?after=${encodeURIComponent(second.files[0].path)}`)).json();
    expect(rest).toEqual({ files: [], next: null });
    // Only its own business's, whatever business the request names.
    expect(world.db.rpcs.filter((r) => r.fn === "backup_file_list").every((r) => r.args.p_company === CO)).toBe(true);
  });

  it("downloads its own business's files, and no one else's", async () => {
    await withBackupKey();
    const res = await asKey(`/api/off-site/files/download?path=${encodeURIComponent(`${CO}/visits/v1/a.jpg`)}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("a photo");
    for (const path of [`${OTHER}/visits/v9/theirs.jpg`, `${CO}/../${OTHER}/visits/v9/theirs.jpg`, `${CO}/visits//a.jpg`, `${CO}/nothing-here.jpg`, ""]) {
      expect((await asKey(`/api/off-site/files/download?path=${encodeURIComponent(path)}`)).status, path).toBe(404);
    }
  });

  it("refuses a path with an encoded \"..\" (a URL would fold it away), without going near Storage", async () => {
    await withBackupKey();
    // Stored under those very names, so only the path check stands between them and a download.
    const sneaky = [
      `${CO}/%2e%2e/${OTHER}/visits/v9/theirs.jpg`,
      `${CO}/%2E%2E/%2e%2e/backups/crewtavo-backup-20261129-0705.dump`,
      `${CO}/%252e%252e/${OTHER}/visits/v9/theirs.jpg`,
      `${CO}/visits/v1/a.jpg?x=1`,
      `${CO}/visits/v1/a.jpg#x`,
    ];
    for (const path of sneaky) world.db.files[path] = new TextEncoder().encode("not for the key");
    for (const path of sneaky) {
      expect(businessFilePath(CO, path), path).toBeNull();
      const res = await asKey(`/api/off-site/files/download?path=${encodeURIComponent(path)}`);
      expect(res.status, path).toBe(404);
    }
    // The once-encoded form too, as Hono decodes the query only once.
    expect((await asKey(`/api/off-site/files/download?path=${CO}/%252e%252e/%252e%252e/backups/x.dump`)).status).toBe(404);
    expect(world.db.rpcs.filter((r) => r.fn === "backup_file_object")).toEqual([]);
  });

  it("only downloads a name that's really one of the business's stored files", async () => {
    await withBackupKey();
    world.db.rpc.backup_file_object = () => [];
    expect((await asKey(`/api/off-site/files/download?path=${encodeURIComponent(`${CO}/visits/v1/a.jpg`)}`)).status).toBe(404);
    expect(world.db.rpcs.filter((r) => r.fn === "backup_file_object").map((r) => r.args)).toEqual([{ p_company: CO, p_name: `${CO}/visits/v1/a.jpg` }]);
  });

  it("for its own business only, whatever business the request names", async () => {
    await withBackupKey(OTHER);
    const list = await (await asKey("/api/off-site/files")).json();
    expect(list.files.map((f: Row) => f.path)).toEqual([`${OTHER}/visits/v9/theirs.jpg`]);
    expect((await asKey(`/api/off-site/files/download?path=${encodeURIComponent(`${CO}/visits/v1/a.jpg`)}`)).status).toBe(404);
  });

  it("can't import, or do anything else", async () => {
    await withBackupKey();
    const routes: Array<[string, string, unknown?]> = [
      ["POST", "/api/import/cf-ghl", { files: { "cf-customers.csv": "Id\r\n" }, dry_run: true }],
      ["GET", "/api/import/cf-ghl/key"], ["POST", "/api/import/cf-ghl/key"], ["DELETE", "/api/import/cf-ghl/key"],
      ["GET", "/api/backup-key"], ["POST", "/api/backup-key"], ["DELETE", "/api/backup-key"],
      ["GET", "/api/backups"], ["POST", "/api/backups/list", { password: "x" }], ["POST", "/api/backups", { password: "x" }],
      ["POST", "/api/backups/00000000-0000-4000-9000-000000000002/download", { password: "x" }],
      ["GET", "/api/settings/sending"], ["GET", "/api/calendar-feed"], ["GET", "/api/me"],
    ];
    for (const [method, path, body] of routes) {
      const res = await asKey(path, BACKUP_KEY, { method, body });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(world.db.rpcs.map((r) => r.fn)).not.toContain("import_cf_ghl");
    expect(world.db.tables.backup_keys).toHaveLength(1);
    expect(world.opened).toEqual([]);
  });
});

describe("without the backup key", () => {
  it("an import key can't list or download backups or files", async () => {
    await withImportKey();
    for (const path of ["/api/off-site/backups", "/api/off-site/backups/latest", "/api/off-site/files", `/api/off-site/files/download?path=${encodeURIComponent(`${CO}/visits/v1/a.jpg`)}`]) {
      expect((await asKey(path, IMPORT_KEY)).status, path).toBe(401);
    }
    expect(world.opened).toEqual([]);
  });

  it("nor can the owner signed in (their downloads ask for their password instead)", async () => {
    await withBackupKey();
    for (const path of ["/api/off-site/backups", "/api/off-site/backups/latest", "/api/off-site/files"]) {
      expect((await call(path, "Bearer a-signed-in-token")).status, path).toBe(401);
    }
    expect(world.opened).toEqual([]);
  });

  it("nor a wrong key", async () => {
    await withBackupKey();
    const res = await asKey("/api/off-site/backups/latest", "oeb_wrongwrongwrongwrongwrongwrongwrongwrong1");
    expect(res.status).toBe(401);
    expect(world.opened).toEqual([]);
  });

  it("and a wrong key from the same address, again and again, is told to wait", async () => {
    world.db.rpc.rate_limit_hit = () => false;
    expect((await asKey("/api/off-site/files", "oeb_wrongwrongwrongwrongwrongwrongwrongwrong1")).status).toBe(429);
  });
});

describe("the owner's key", () => {
  it("is made, shown once, kept only as a hash, and on every owner's bell", async () => {
    const res = await call("/api/backup-key", "Bearer token", { method: "POST" });
    expect(res.status).toBe(201);
    const { key, hint } = await res.json();
    expect(key).toMatch(/^oeb_[A-Za-z0-9_-]{43}$/);
    const stored = world.db.tables.backup_keys![0]!;
    expect(stored).toMatchObject({ company_id: CO, key_hash: await sha256Hex(key), hint, created_by: "viewer" });
    expect(JSON.stringify(world.db.tables)).not.toContain(key);
    expect((await (await call("/api/backup-key", "Bearer token")).json()).key).toEqual({ hint, created_at: stored.created_at, last_used_at: null });
    await vi.waitFor(() => expect(world.db.tables.notifications!.map((n) => n.user_id).sort()).toEqual(["other-owner", "viewer"]));
    // The import key is a different thing: making a backup key leaves it alone.
    expect(world.db.tables.import_keys).toEqual([]);
  });

  it("works until it's turned off, and a new one stops the old", async () => {
    const first = (await (await call("/api/backup-key", "Bearer token", { method: "POST" })).json()).key as string;
    expect((await asKey("/api/off-site/backups", first)).status).toBe(200);
    world.who = { sub: "viewer" };
    const second = (await (await call("/api/backup-key", "Bearer token", { method: "POST" })).json()).key as string;
    expect((await asKey("/api/off-site/backups", first)).status).toBe(401);
    expect((await asKey("/api/off-site/backups", second)).status).toBe(200);
    world.who = { sub: "viewer" };
    expect((await call("/api/backup-key", "Bearer token", { method: "DELETE" })).status).toBe(200);
    expect(world.db.tables.backup_keys).toEqual([]);
    expect((await asKey("/api/off-site/backups/latest", second)).status).toBe(401);
    expect((await asKey("/api/off-site/files", second)).status).toBe(401);
    expect(world.opened).toEqual([]);
  });

  it("is the owner's alone", async () => {
    for (const role of ["admin", "office", "crew"]) {
      seed(role);
      for (const method of ["GET", "POST", "DELETE"]) {
        expect((await call("/api/backup-key", "Bearer token", { method })).status, `${role} ${method}`).toBe(403);
      }
      expect(world.db.tables.backup_keys).toEqual([]);
    }
  });
});

describe("a file's path", () => {
  it("is only one under the business's own folder, with no tricks", () => {
    expect(businessFilePath(CO, `${CO}/visits/v1/a.jpg`)).toBe(`${CO}/visits/v1/a.jpg`);
    for (const path of [undefined, "", CO, `${CO}`, `${OTHER}/a.jpg`, `${CO}0/a.jpg`, `${CO}/../${OTHER}/a.jpg`, `${CO}/./a.jpg`, `${CO}/a//b.jpg`, `${CO}/a\\..\\b.jpg`, `${CO}/a\nb.jpg`, `${CO}/${"x".repeat(1100)}`]) {
      expect(businessFilePath(CO, path), String(path)).toBeNull();
    }
  });
});

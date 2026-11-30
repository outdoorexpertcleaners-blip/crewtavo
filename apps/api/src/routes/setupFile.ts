/**
 * The setup file (Settings → Your data; services/setupFile.ts, core setupFile.ts): the business's
 * setup as one file, to copy from the test site to the live site. Owners and admins who change the
 * settings, on both sites: it holds no secret and no customer, and bringing it in changes the setup.
 *   GET  /api/setup-file          the setup as a .json file to download
 *   POST /api/setup-file/preview  what bringing the file sent in would add and change here; nothing is written
 *   POST /api/setup-file/apply    bring it in, and what it did
 * The file is sent as the request's body, up to SETUP_FILE_MAX_BYTES (app.ts lets it be that large).
 * Nothing here sends a text or an email: a sequence or rule new to the site arrives turned off, one
 * already here keeps its on or off, and a setting that charges or sends by itself is never turned on.
 */
import { ADMINS } from "@crewtavo/core";
import { setupFileName } from "@crewtavo/core/setupFile";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { HttpError } from "../lib/http";
import { allow } from "../lib/limit";
import { adminClient } from "../lib/supabase";
import { applySetup, buildSetupFile, NOT_A_SETUP_FILE, previewSetup, readSetupFile, setupFileJson, type SetupTarget } from "../services/setupFile";

export const setupFile = new Hono<AppEnv>();

const admins = [requireUser, requireCompany(ADMINS, "settings")] as const;

const target = (c: Context<AppEnv>): SetupTarget => ({ admin: adminClient(c.env), companyId: c.var.companyId, userId: c.var.userId, permissions: c.var.permissions });

/** The file sent, read and checked (services/setupFile.ts readSetupFile). */
async function sentFile(c: Context<AppEnv>) {
  let raw: string;
  try {
    raw = await c.req.text();
  } catch {
    throw new HttpError(400, NOT_A_SETUP_FILE);
  }
  return readSetupFile(raw);
}

setupFile.get("/setup-file", ...admins, async (c) => {
  if (!(await allow(c.env, `setup-file:${c.var.companyId}`, 30, 3600))) throw new HttpError(429, "Too many downloads at once. Wait a while and try again.");
  const file = await buildSetupFile(adminClient(c.env), c.var.companyId, new Date(), c.var.permissions);
  const body = setupFileJson(file);
  const name = setupFileName(file.from.name, file.made_at.slice(0, 10));
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" });
});

setupFile.post("/setup-file/preview", ...admins, async (c) => {
  if (!(await allow(c.env, `setup-file-in:${c.var.companyId}`, 60, 3600))) throw new HttpError(429, "Too many setup files at once. Wait a while and try again.");
  return c.json(await previewSetup(target(c), await sentFile(c)));
});

setupFile.post("/setup-file/apply", ...admins, async (c) => {
  if (!(await allow(c.env, `setup-file-in:${c.var.companyId}`, 60, 3600))) throw new HttpError(429, "Too many setup files at once. Wait a while and try again.");
  return c.json(await applySetup(target(c), await sentFile(c)));
});

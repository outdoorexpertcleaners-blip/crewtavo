/**
 * Settings → Your data: the download of everything and the backups are the owner's alone (they hold
 * every client, the team's pay and subs' details). Admins who change the settings see it too, for the
 * setup file only (SetupFileCard.tsx), which holds no client and no secret.
 */
import { describe, expect, it } from "vitest";
import { readSetupChoice } from "../src/features/settings/SetupFileCard";
import { settingsGroups } from "../src/features/settings/sections";

describe("Settings → Your data", () => {
  const tabs = (role: string, permissions: string[]) =>
    settingsGroups({ role, permissions, config: { singleCompany: false, platform: "docker" } } as never)
      .flatMap((g) => g.items)
      .flatMap((i) => ("tab" in i ? [i.tab] : []));

  it("shows to the owner, and to admins who change the settings, for the setup file", () => {
    expect(tabs("owner", [])).toContain("data");
    expect(tabs("admin", ["settings"])).toContain("data");
    expect(tabs("admin", ["team", "apps", "sales"])).not.toContain("data");
    for (const role of ["office", "estimator", "crew_lead", "field_crew", "subcontractor"]) {
      expect(tabs(role, ["settings", "team", "apps", "sales"]), role).not.toContain("data");
    }
  });
});

describe("choosing a setup file", () => {
  const chosen = (text: string, size = text.length) => ({ size, text: async () => text });

  it("reads the file the server checks", async () => {
    expect(await readSetupChoice(chosen('{"format":"business-setup","version":1}'))).toEqual({ format: "business-setup", version: 1 });
  });

  it("says plainly when it isn't one, or is too large", async () => {
    await expect(readSetupChoice(chosen("name,phone\nA,B"))).rejects.toThrow("That isn't a setup file. Choose the .json file made by Download setup file, under Settings → Your data on the other site.");
    await expect(readSetupChoice(chosen("{}", 41 * 1024 * 1024))).rejects.toThrow("That file is too large. A setup file can be up to 40 MB.");
  });
});

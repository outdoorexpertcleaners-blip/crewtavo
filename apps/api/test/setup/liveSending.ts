/**
 * Every test here runs as a business whose brands are both live (Settings → Sending), so the tests
 * of quotes, reminders, sign-in codes, Quo and the rest see sending as it was before the safety
 * locks. The locks themselves are tested in test/sendingLocks.test.ts, which turns this off
 * (vi.unmock) and gives each company its own settings.
 */
import { vi } from "vitest";

vi.mock("../../src/lib/sending", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/sending")>();
  const { sendingSettings } = await import("@crewtavo/core/sending");
  return {
    ...actual,
    companySending: async () => sendingSettings({ washing: "live", lights: "live" }),
    companyTeam: async () => ({ emails: [], phones: [] }),
    sendingAllowed: async () => ({ allowed: true as const, why: "live" as const }),
  };
});

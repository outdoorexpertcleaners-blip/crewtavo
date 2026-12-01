/**
 * A refused invoice action says why (features/invoices/actionErrors.ts). The case it was made for:
 * Delete draft on an invoice that was sent and moved back to draft, which the database refuses
 * while Stripe still has its copy open (20261018000911_stripe_money_followups.sql). Pressing Delete
 * used to look like nothing happened; now a toast names what didn't happen and gives the reason.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// What refreshing a turned-away sign-in comes back with, set per test.
const refresh = vi.hoisted(() => ({ outcome: "ok" as "ok" | "offline" | "expired" }));
vi.mock("../src/lib/api", () => ({ refreshSignIn: () => Promise.resolve(refresh.outcome) }));

import { actionFailed, READ_MS } from "../src/features/invoices/actionErrors";
import { ApiError, friendlyDbError, SESSION_EXPIRED } from "../src/lib/errors";
import { dismissToast, getToasts } from "../src/lib/toast";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const STRIPE_OPEN = "Stripe still has this invoice open. It's voided there within a few minutes of going back to draft, and then it can be deleted. If it isn't, void this invoice instead";

beforeEach(() => {
  for (const item of getToasts()) dismissToast(item.id);
});

const showing = () => getToasts().filter((item) => !item.leaving);

describe("a refused invoice action", () => {
  it("shows the database's own reason under a title saying what didn't happen", () => {
    // As the DELETE comes back: 400 with the trigger's 22023 and its sentence.
    const refused = friendlyDbError({ code: "22023", message: STRIPE_OPEN, details: null, hint: null });
    actionFailed("Couldn't delete the draft")(refused);
    const [shown] = showing();
    expect(shown).toMatchObject({ kind: "error", title: "Couldn't delete the draft", description: STRIPE_OPEN, duration: READ_MS });
  });

  // The app-wide handler stays quiet for these (they're inline) unless the person is signed out for good.
  it("after a turned-away sign-in is refreshed, says to try again under the same title", async () => {
    refresh.outcome = "ok";
    actionFailed("Couldn't void the invoice")(new ApiError("Your session has expired. Sign in again.", 401));
    await vi.waitFor(() => expect(showing()[0]).toMatchObject({ kind: "error", title: "Couldn't void the invoice", description: "That didn't go through. Try again." }));
  });

  it("says no connection when the sign-in couldn't be refreshed for lack of one", async () => {
    refresh.outcome = "offline";
    actionFailed("Couldn't delete the draft")(new ApiError("Your session has expired. Sign in again.", 401));
    await vi.waitFor(() => expect(showing()[0]).toMatchObject({ title: "Couldn't delete the draft", description: "No internet connection. Check your Wi-Fi or signal and try again." }));
  });

  it("leaves a sign-in that's over for good to the app-wide handler, which sends them to sign in", async () => {
    refresh.outcome = "expired";
    actionFailed("Couldn't void the invoice")(new ApiError("Your session has expired. Sign in again.", 401));
    actionFailed("Couldn't void the invoice")(new ApiError("Your session has expired. Sign in again.", 401, SESSION_EXPIRED));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showing()).toEqual([]);
  });

  it("says no connection as no connection", () => {
    actionFailed("Couldn't write off the invoice")(new ApiError("No internet connection. Check your Wi-Fi or signal and try again.", 0, "network"));
    expect(showing()[0]).toMatchObject({ title: "Couldn't write off the invoice", description: "No internet connection. Check your Wi-Fi or signal and try again." });
  });
});

describe("the invoice page's menu actions", () => {
  const page = source("../src/features/invoices/InvoicePage.tsx");
  // Each one shows its own toast, so the app-wide one (lib/queryClient.ts) is turned off for it: one toast, not two.
  for (const name of ["update", "writeOff", "remove", "removeLateFee"]) {
    it(`${name} says why it was refused, once`, () => {
      const start = page.indexOf(`const ${name} = useMutation({`);
      const block = page.slice(start, page.indexOf("\n  });", start));
      expect(block).toContain("inline: true");
      expect(block).toContain("actionFailed(");
    });
  }
});

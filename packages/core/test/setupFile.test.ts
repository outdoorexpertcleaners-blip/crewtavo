import { describe, expect, it } from "vitest";
import { SETUP_AREAS, SETUP_SETTINGS, SETUP_SETTINGS_GUARDED, SETUP_SETTINGS_KEYS, SETUP_SETTINGS_NEVER, setupAreaLine, setupFileName, setupUnchanged, type SetupAreaReport } from "../src/setupFile";

describe("what a setup file carries", () => {
  it("never carries the safety lock, payments, connections or anything else kept back", () => {
    for (const key of Object.keys(SETUP_SETTINGS_NEVER)) expect(SETUP_SETTINGS_KEYS).not.toContain(key);
    // The ones that matter most, said outright.
    for (const key of ["sending", "autopay", "maps", "ai", "marketing", "social", "storage", "big_proposal"]) expect(SETUP_SETTINGS_KEYS).not.toContain(key);
  });

  it("never carries who a client's contacts hear from, and guards what charges or sends by itself", () => {
    expect(SETUP_SETTINGS_KEYS).not.toContain("contact_messages");
    expect(SETUP_SETTINGS_NEVER.contact_messages).toBeTruthy();
    const late = SETUP_SETTINGS_GUARDED.late_fee!;
    expect(late.on({ type: "percent", amount: 5, grace_days: 10 })).toBe(true);
    expect(late.on({ type: "flat", amount: 25 })).toBe(true);
    // As the hourly task reads it: any amount counts.
    expect(late.on({ type: "flat", amount: 0 })).toBe(true);
    for (const off of [undefined, null, {}, { type: "none", amount: 5 }, { type: "flat", amount: "25" }]) expect(late.on(off)).toBe(false);
    const send = SETUP_SETTINGS_GUARDED.payment_schedule!;
    expect(send.on({ send: true })).toBe(true);
    for (const off of [undefined, null, {}, { send: false }, { send: "yes" }]) expect(send.on(off)).toBe(false);
    for (const key of Object.keys(SETUP_SETTINGS_GUARDED)) expect(SETUP_SETTINGS_KEYS).toContain(key);
  });

  it("carries the settings the business chose, each with a name people know it by", () => {
    for (const key of ["payment_terms_days", "quote_valid_days", "payment_schedule", "working_hours", "arrival_window_min", "review_url", "review_url_lights", "sequence_alert_phone", "clock", "weather_rules"]) {
      expect(SETUP_SETTINGS_KEYS).toContain(key);
    }
    for (const label of Object.values(SETUP_SETTINGS)) expect(label).toMatch(/^[A-Z]/);
    expect(new Set(SETUP_AREAS.map((a) => a.key)).size).toBe(SETUP_AREAS.length);
  });

  it("brings in the price list before what names its items", () => {
    const order = SETUP_AREAS.map((a) => a.key);
    for (const after of ["settings", "quote_templates", "checklists", "booking_forms"] as const) expect(order.indexOf("services")).toBeLessThan(order.indexOf(after));
    expect(order.indexOf("contract_sections")).toBeLessThan(order.indexOf("document_templates"));
    expect(order.indexOf("document_templates")).toBeLessThan(order.indexOf("quote_templates"));
  });
});

describe("how a preview reads", () => {
  const area = (over: Partial<SetupAreaReport>): SetupAreaReport => ({ area: "services", label: "Price list", added: [], changed: [], same: 0, failed: [], notes: [], ...over });

  it("counts what's added, updated, the same and not brought in", () => {
    expect(setupAreaLine(area({ added: ["A", "B"], changed: ["C"], same: 4 }))).toBe("2 added, 1 updated, 4 already the same");
    expect(setupAreaLine(area({ failed: [{ name: "X", error: "No." }] }))).toBe("1 couldn't be brought in");
    expect(setupAreaLine(area({}))).toBe("Nothing in the file");
  });

  it("knows when bringing the file in again would change nothing", () => {
    expect(setupUnchanged({ from: { name: "A", made_at: "" }, areas: [area({ same: 3 })] })).toBe(true);
    expect(setupUnchanged({ from: { name: "A", made_at: "" }, areas: [area({ same: 3, changed: ["C"] })] })).toBe(false);
  });

  it("names the file after the business and the day", () => {
    expect(setupFileName("Test Site Cleaners, LLC", "2026-11-30")).toBe("test-site-cleaners-llc-setup-2026-11-30.json");
    expect(setupFileName("!!!", "2026-11-30")).toBe("business-setup-2026-11-30.json");
  });
});

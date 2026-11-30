import { describe, expect, it } from "vitest";
import {
  allLive, brandLive, checkedAs, heldReason, isHeldReason, lockBrand, normalizeEmail, onList, parseTestEmails, parseTestPhones, sendingDecision, sendingLocked, sendingSettings, testBrands,
} from "../src/sending";

describe("Sending settings", () => {
  it("are test mode for both brands when nothing is saved", () => {
    expect(sendingSettings(null)).toEqual({ washing: "test", lights: "test", test_emails: [], test_phones: [] });
    expect(sendingSettings("live")).toEqual({ washing: "test", lights: "test", test_emails: [], test_phones: [] });
    expect(sendingSettings([])).toEqual({ washing: "test", lights: "test", test_emails: [], test_phones: [] });
  });

  it("are live only when a brand says exactly live", () => {
    expect(sendingSettings({ washing: "live", lights: "LIVE" })).toMatchObject({ washing: "live", lights: "test" });
    expect(sendingSettings({ washing: true, lights: "on" })).toMatchObject({ washing: "test", lights: "test" });
  });

  it("stay in test mode under the server's lock, whatever is saved", () => {
    expect(sendingSettings({ washing: "live", lights: "live", test_phones: ["4705550101"] }, { locked: true })).toEqual({
      washing: "test", lights: "test", test_emails: [], test_phones: ["+14705550101"],
    });
  });

  it("keep the lists clean: lowercase emails, E.164 phones, no repeats or junk, at most 10", () => {
    const s = sendingSettings({
      test_emails: [" Will@Example.com ", "will@example.com", "nope", 5],
      test_phones: ["(470) 555-0101", "+14705550101", "call me", null, ...Array.from({ length: 12 }, (_, i) => `470555${1100 + i}`)],
    });
    expect(s.test_emails).toEqual(["will@example.com"]);
    expect(s.test_phones[0]).toBe("+14705550101");
    expect(s.test_phones).toHaveLength(10);
  });
});

describe("the server lock", () => {
  it("is on for SENDING_LOCK=test, and for any other value but off or live (a typo locks)", () => {
    expect(sendingLocked("test")).toBe(true);
    expect(sendingLocked(" TEST ")).toBe(true);
    for (const v of ["true", "1", "yes", "on", "tset"]) expect(sendingLocked(v)).toBe(true);
    expect(sendingLocked(undefined)).toBe(false);
    expect(sendingLocked("")).toBe(false);
    expect(sendingLocked("  ")).toBe(false);
    expect(sendingLocked("live")).toBe(false);
    expect(sendingLocked("OFF")).toBe(false);
  });
});

describe("the brand a picked line is checked as", () => {
  it("is the client's own when the pick agrees, or there's no pick", () => {
    expect(lockBrand("lights", "lights")).toBe("lights");
    expect(lockBrand(undefined, "lights")).toBe("lights");
    expect(lockBrand(null, null)).toBeNull();
  });

  it("is no brand (both must be live) when the pick isn't the client's, or their brand isn't known", () => {
    expect(lockBrand("washing", "lights")).toBeNull();
    expect(lockBrand("lights", "washing")).toBeNull();
    expect(lockBrand("washing", null)).toBeNull();
  });

  it("is passed to a send only when it differs from the brand sent as", () => {
    expect(checkedAs(undefined, "lights")).toEqual({});
    expect(checkedAs("lights", "lights")).toEqual({});
    expect(checkedAs("washing", "lights")).toEqual({ lockBrand: null });
    expect(checkedAs("washing", null)).toEqual({ lockBrand: null });
    expect(checkedAs(undefined, null)).toEqual({});
  });

  it("so the wash line can't text a lights client while only washing is live", () => {
    const washingLive = sendingSettings({ washing: "live" });
    expect(sendingDecision(washingLive, { channel: "sms", to: "+14705550101", brand: lockBrand("washing", "lights") }).allowed).toBe(false);
    expect(sendingDecision(washingLive, { channel: "sms", to: "+14705550101", brand: lockBrand("washing", "washing") }).allowed).toBe(true);
  });
});

describe("test lists as typed", () => {
  it("read emails one per line or with commas, lowercase, without repeats", () => {
    expect(parseTestEmails("Will@Example.com\nwill@example.com, office@example.com")).toEqual(["will@example.com", "office@example.com"]);
    expect(parseTestEmails([])).toEqual([]);
    expect(() => parseTestEmails("not-an-email")).toThrow(/isn't an email address/);
    expect(() => parseTestEmails(Array.from({ length: 11 }, (_, i) => `t${i}@example.com`))).toThrow(/Up to 10/);
  });

  it("read phones in E.164", () => {
    expect(parseTestPhones("(470) 555-0101; 470.555.0102")).toEqual(["+14705550101", "+14705550102"]);
    expect(() => parseTestPhones("call me")).toThrow(/isn't a phone number/);
    expect(() => parseTestPhones(Array.from({ length: 11 }, (_, i) => `470555${1000 + i}`))).toThrow(/Up to 10/);
  });

  it("normalize an email or give nothing", () => {
    expect(normalizeEmail("  A@B.co ")).toBe("a@b.co");
    expect(normalizeEmail("a@b")).toBe("");
    expect(normalizeEmail(null)).toBe("");
  });
});

describe("whether a brand is live", () => {
  it("is per brand, and both for a message about neither", () => {
    const wash = sendingSettings({ washing: "live" });
    expect(brandLive(wash, "washing")).toBe(true);
    expect(brandLive(wash, "lights")).toBe(false);
    expect(brandLive(wash, null)).toBe(false);
    expect(allLive(wash)).toBe(false);
    expect(allLive(sendingSettings({ washing: "live", lights: "live" }))).toBe(true);
    expect(testBrands(wash)).toEqual(["lights"]);
    expect(testBrands(sendingSettings(null))).toEqual(["washing", "lights"]);
  });
});

describe("may it send", () => {
  const settings = sendingSettings({ washing: "live", test_emails: ["will@example.com"], test_phones: ["+14705550101"] });
  const team = { emails: ["lexi@example.com"], phones: ["+14705550199"] };

  it("sends anything about a live brand", () => {
    expect(sendingDecision(settings, { channel: "email", to: "jane@customer.com", brand: "washing" })).toEqual({ allowed: true, why: "live" });
    expect(sendingDecision(settings, { channel: "sms", to: "+14045551234", brand: "washing" })).toEqual({ allowed: true, why: "live" });
  });

  it("holds a customer's message about a brand in test mode, or about no brand while one is", () => {
    const lights = sendingDecision(settings, { channel: "email", to: "jane@customer.com", brand: "lights" });
    expect(lights).toEqual({ allowed: false, reason: heldReason("email", "lights") });
    expect(lights.allowed || lights.reason).toMatch(/^Held: Christmas lights is in test mode, so emails only go to the test list and the team/);
    const none = sendingDecision(settings, { channel: "sms", to: "+14045551234" });
    expect(none.allowed).toBe(false);
    expect(none.allowed || none.reason).toMatch(/texts only go to the test list/);
  });

  it("sends to the test list in any mode, matched loosely", () => {
    expect(sendingDecision(settings, { channel: "email", to: " WILL@example.com", brand: "lights" })).toEqual({ allowed: true, why: "test_list" });
    expect(sendingDecision(settings, { channel: "sms", to: "(470) 555-0101", brand: "lights" })).toEqual({ allowed: true, why: "test_list" });
    // A phone on the list isn't an email address on it.
    expect(sendingDecision(settings, { channel: "email", to: "+14705550101", brand: "lights" }).allowed).toBe(false);
  });

  it("sends to the team, once it's given", () => {
    expect(sendingDecision(settings, { channel: "email", to: "lexi@example.com", brand: "lights" }).allowed).toBe(false);
    expect(sendingDecision(settings, { channel: "email", to: "Lexi@Example.com", brand: "lights" }, team)).toEqual({ allowed: true, why: "team" });
    expect(sendingDecision(settings, { channel: "sms", to: "470-555-0199", brand: null }, team)).toEqual({ allowed: true, why: "team" });
  });

  it("never matches a blank recipient", () => {
    expect(sendingDecision(settings, { channel: "sms", to: "", brand: "lights" }, team).allowed).toBe(false);
    expect(onList({ emails: [""], phones: [""] }, "email", "")).toBe(false);
  });

  it("holds everything under the server lock but the list and the team", () => {
    const locked = sendingSettings({ washing: "live", lights: "live", test_emails: ["will@example.com"] }, { locked: true });
    expect(sendingDecision(locked, { channel: "email", to: "jane@customer.com", brand: "washing" }).allowed).toBe(false);
    expect(sendingDecision(locked, { channel: "email", to: "will@example.com", brand: "washing" }).allowed).toBe(true);
  });

  it("says a held message was held", () => {
    expect(isHeldReason(heldReason("sms", "washing"))).toBe(true);
    expect(isHeldReason("Couldn't reach Quo.")).toBe(false);
    expect(heldReason("sms", "washing")).toMatch(/Settings → Sending/);
  });
});

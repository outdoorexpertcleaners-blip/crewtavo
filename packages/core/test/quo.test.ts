import { describe, expect, it } from "vitest";
import { parseTestNumbers, quoBrandOf, quoIncomingText, quoLineFor, quoNumberAllowed, quoSettings } from "../src/quo";
import { sendingSettings } from "../src/sending";

const wash = { id: "PNwash", number: "+14044349990", name: "Main Wash Line" };
const lights = { id: "PNlights", number: "+14703007296", name: "Main Lighting Line" };

describe("Quo settings", () => {
  it("are test only unless they say otherwise", () => {
    expect(quoSettings(null)).toEqual({ practice: false, test_only: true, test_numbers: [], lines: {}, webhook_id: null });
    expect(quoSettings({ test_only: "no" }).test_only).toBe(true);
    expect(quoSettings({ test_only: false }).test_only).toBe(false);
  });

  it("keep only well-formed lines", () => {
    expect(quoSettings({ lines: { washing: wash, lights: { id: 5 } } }).lines).toEqual({ washing: wash });
  });
});

describe("test numbers", () => {
  it("are read as typed, without repeats", () => {
    expect(parseTestNumbers("(470) 555-0101\n470-555-0101, +1 470 555 0102")).toEqual(["+14705550101", "+14705550102"]);
    expect(parseTestNumbers([])).toEqual([]);
  });

  it("say what's wrong", () => {
    expect(() => parseTestNumbers("call me")).toThrow(/isn't a phone number/);
    expect(() => parseTestNumbers(Array.from({ length: 11 }, (_, i) => `470555${String(1000 + i)}`))).toThrow(/Up to 10/);
  });

  it("follow Settings → Sending: the test phones and the team while a brand is in test mode, anyone once it's live", () => {
    const test = sendingSettings({ test_phones: ["+14705550101"] });
    expect(quoNumberAllowed(test, "(470) 555-0101", "washing")).toBe(true);
    expect(quoNumberAllowed(test, "+14045551234", "washing")).toBe(false);
    expect(quoNumberAllowed(test, null, "washing")).toBe(false);
    expect(quoNumberAllowed(test, "+14045551234", "lights", { emails: [], phones: ["+14045551234"] })).toBe(true);
    const washLive = sendingSettings({ washing: "live", test_phones: [] });
    expect(quoNumberAllowed(washLive, "+14045551234", "washing")).toBe(true);
    expect(quoNumberAllowed(washLive, "+14045551234", "lights")).toBe(false);
    // A text about neither brand needs both live.
    expect(quoNumberAllowed(washLive, "+14045551234", null)).toBe(false);
    expect(quoNumberAllowed(sendingSettings({ washing: "live", lights: "live" }), "+14045551234", null)).toBe(true);
    expect(quoNumberAllowed(sendingSettings({ washing: "live", lights: "live" }), "not a number", null)).toBe(false);
  });
});

describe("which line", () => {
  it("is the brand's own, and never the other brand's", () => {
    expect(quoLineFor({ lines: { washing: wash, lights } }, "lights")).toBe(lights);
    expect(quoLineFor({ lines: { washing: wash, lights } }, "washing")).toBe(wash);
    expect(quoLineFor({ lines: { lights } }, "washing")).toBeNull();
    expect(quoLineFor({ lines: { washing: wash } }, "lights")).toBeNull();
    expect(quoLineFor({ lines: {} }, "washing")).toBeNull();
  });

  it("for a text about no brand is whichever is set, the wash line first", () => {
    expect(quoLineFor({ lines: { washing: wash, lights } })).toBe(wash);
    expect(quoLineFor({ lines: { lights } }, null)).toBe(lights);
    expect(quoLineFor({ lines: {} })).toBeNull();
  });

  it("a line is for", () => {
    expect(quoBrandOf({ lines: { washing: wash, lights } }, "PNlights")).toBe("lights");
    expect(quoBrandOf({ lines: { washing: wash } }, "PNother")).toBeNull();
  });
});

describe("a text that came in", () => {
  const event = (over: Record<string, unknown> = {}, ctx: Record<string, unknown> = {}) => ({
    id: "EV1",
    type: "message.received",
    data: {
      resource: { id: "AC1", direction: "incoming", text: "Yes please book me", status: "received", ...over },
      context: { orgId: "OR1", phoneNumberId: "PNwash", senderIdentifier: "+14705550101", recipientIdentifiers: ["+14044349990"], ...ctx },
    },
  });

  it("is read from a message.received event", () => {
    expect(quoIncomingText(event())).toEqual({ id: "AC1", from: "+14705550101", text: "Yes please book me", phoneNumberId: "PNwash" });
    expect(quoIncomingText(event({}, { senderIdentifier: { phoneNumber: "+14705550101" } }))?.from).toBe("+14705550101");
  });

  it("is nothing for other events, outgoing texts or senders without a number", () => {
    expect(quoIncomingText({ ...event(), type: "call.completed" })).toBeNull();
    expect(quoIncomingText(event({ direction: "outgoing" }))).toBeNull();
    expect(quoIncomingText(event({}, { senderIdentifier: null }))).toBeNull();
    expect(quoIncomingText(null)).toBeNull();
  });
});

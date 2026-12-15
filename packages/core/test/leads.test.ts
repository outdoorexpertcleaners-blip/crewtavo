/**
 * Leads sent in by Zapier from Facebook Lead Ads (leads.ts): field names read loosely, the brand
 * required, a phone or email required, and the request's title and details; and what the AI phone
 * receptionist sends: a name as heard, "Unknown caller", an email read out. Every name here is made up.
 */
import { describe, expect, it } from "vitest";
import { addressSpellingNote, inboundLeadDetails, inboundLeadTitle, isAiBooking, leadBrand, matchedAddressParts, oneLineAddress, readInboundLead, sameStreet, spokenEmail, streetsAlike, splitStreet, tidyPersonName } from "../src/leads";

describe("an inbound lead", () => {
  it("reads Zapier's fields however they were named", () => {
    const read = readInboundLead({
      "First Name": "Jane", last_name: "Sample", "Phone Number": "+1 (404) 555-0123", Email: " Jane@Example.com ", Street: "10 Test Way", City: "Milton", ZIP: 30004,
      brand: "Washing", campaign_name: "Spring wash", "Ad Set Name": "Milton homes", ad_name: "Roof video", form_name: "Quote form",
      services: "House washing, Roof cleaning", budget: "$500", "what_is_the_best_time_to_call?": "Evenings", id: "1234567890",
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.lead).toMatchObject({
      name: "Jane Sample", email: "jane@example.com", phone: "+1 (404) 555-0123", brand: "washing", source: "Facebook", externalId: "1234567890",
      address: { line1: "10 Test Way", city: "Milton", postal_code: "30004" }, campaign: "Spring wash", adset: "Milton homes", ad: "Roof video", form: "Quote form",
      services: ["House washing", "Roof cleaning"],
    });
    expect(read.lead.answers).toEqual({ budget: "$500", "what_is_the_best_time_to_call?": "Evenings" });
    expect(inboundLeadTitle(read.lead)).toBe("House washing, Roof cleaning");
    expect(inboundLeadDetails(read.lead)).toBe([
      "Services: House washing, Roof cleaning",
      'Came in from Facebook: campaign "Spring wash", ad set "Milton homes", ad "Roof video", form "Quote form".',
      "Facebook lead ID: 1234567890",
    ].join("\n"));
  });

  it("takes a full name, a source and a list of services", () => {
    const read = readInboundLead({ full_name: "Sam Example", email: "sam@example.com", brand: "Christmas Lights", source: "Instagram", services: ["Roofline", "Trees"] });
    expect(read.ok && read.lead).toMatchObject({ name: "Sam Example", brand: "lights", source: "Instagram", services: ["Roofline", "Trees"], phone: null, externalId: null });
    const bare = readInboundLead({ phone: "4045550123", brand: "lights" });
    expect(bare.ok && inboundLeadTitle(bare.lead)).toBe("Facebook lead");
  });

  it("needs the brand, and a phone or email", () => {
    expect(readInboundLead({ phone: "4045550123" })).toEqual({ ok: false, error: expect.stringContaining("brand") });
    expect(readInboundLead({ name: "Nobody", brand: "washing", email: "not-an-email" })).toEqual({ ok: false, error: "The lead needs a phone number or an email address." });
    expect(readInboundLead([1, 2])).toEqual({ ok: false, error: "Send the lead as a JSON object of fields." });
    expect(leadBrand("Pressure washing")).toBe("washing");
    expect(leadBrand("xmas")).toBe("lights");
    expect(leadBrand("roofing")).toBeNull();
  });

  it("writes a name sent in lower case or capitals properly, and leaves one with capitals as typed", () => {
    expect(tidyPersonName("ava testwash")).toBe("Ava Testwash");
    expect(tidyPersonName("MARY-JO O'BRIEN")).toBe("Mary-Jo O'Brien");
    expect(tidyPersonName("Will McHugh")).toBe("Will McHugh");
    expect(tidyPersonName("  jo   payne ")).toBe("Jo Payne");
    expect(tidyPersonName("Unknown caller")).toBeNull();
    expect(tidyPersonName("unknown")).toBeNull();
    expect(tidyPersonName("555")).toBeNull();
    expect(tidyPersonName("")).toBeNull();
  });

  it("reads an email said out loud, and leaves out one that still isn't an address", () => {
    expect(spokenEmail("ava dot testwash at gmail dot com")).toBe("ava.testwash@gmail.com");
    expect(spokenEmail("jo underscore payne at example dot com")).toBe("jo_payne@example.com");
    expect(spokenEmail(" Jo@Example.com ")).toBe("jo@example.com");
    expect(spokenEmail("jo @ example.com")).toBe("jo@example.com");
    expect(spokenEmail("jo at gmail")).toBeNull();
    expect(spokenEmail("")).toBeNull();
  });

  it("an AI call: the name given, tidied; no name when it was \"Unknown caller\"; the email it heard", () => {
    const call = readInboundLead({
      full_name: "ava testwash", phone: "+14045550185", email: "ava dot testwash at gmail dot com", street: "5 Test Ln", city: "Milton", state: "GA",
      brand: "washing", source: "AI receptionist", services: "House washing", external_id: "ai-booking-1",
    });
    expect(call.ok && call.lead).toMatchObject({
      name: "Ava Testwash", spokenName: "Ava Testwash", email: "ava.testwash@gmail.com", phone: "+14045550185",
      address: { line1: "5 Test Ln", city: "Milton", region: "GA" }, source: "AI receptionist", externalId: "ai-booking-1",
    });
    const unknown = readInboundLead({ full_name: "Unknown caller", phone: "+14045550185", brand: "washing", source: "AI receptionist" });
    expect(unknown.ok && unknown.lead).toMatchObject({ name: "+14045550185", spokenName: null, email: null });
    const split = readInboundLead({ first_name: "JO", last_name: "PAYNE", phone: "4045550186", brand: "washing" });
    expect(split.ok && split.lead.spokenName).toBe("Jo Payne");
  });
});

describe("a whole address sent in the street field", () => {
  const lead = (fields: Record<string, unknown>) => {
    const read = readInboundLead({ phone: "4045550187", brand: "washing", ...fields });
    if (!read.ok) throw new Error(read.error);
    return read.lead.address;
  };

  it("is split into street, town, state and zip, as the AI receptionist sends it", () => {
    expect(lead({ street: "1243 Fisker Trace, Milton, GA 30004" })).toEqual({ line1: "1243 Fisker Trace", city: "Milton", region: "GA", postal_code: "30004" });
    expect(lead({ address: "12 Oak St, Apt 2, Johns Creek, ga 30097-1234, USA" })).toEqual({ line1: "12 Oak St, Apt 2", city: "Johns Creek", region: "GA", postal_code: "30097-1234" });
    // A state sent on its own is kept.
    expect(lead({ street: "1243 Fisker Trace, Milton, GA 30004", state: "Georgia" })).toEqual({ line1: "1243 Fisker Trace", city: "Milton", region: "Georgia", postal_code: "30004" });
  });

  it("is left as sent when a town or zip came on its own, or it doesn't end in a town, state and zip", () => {
    expect(lead({ street: "1243 Fisker Trace, Milton, GA 30004", zip: "30004" })).toEqual({ line1: "1243 Fisker Trace, Milton, GA 30004", postal_code: "30004" });
    expect(lead({ street: "1243 Fisker Trace, Milton, GA 30004", city: "Milton" })).toEqual({ line1: "1243 Fisker Trace, Milton, GA 30004", city: "Milton" });
    expect(lead({ street: "1243 Fisker Trace, Milton, GA" })).toEqual({ line1: "1243 Fisker Trace, Milton, GA" });
    expect(lead({ street: "1243 Fisker Trace" })).toEqual({ line1: "1243 Fisker Trace" });
    expect(lead({ street: "Milton, GA 30004" })).toEqual({ line1: "Milton, GA 30004" });
    expect(splitStreet({})).toEqual({});
  });
});

describe("an AI booking's address check", () => {
  it("knows an AI booking by its own id, not its source", () => {
    expect(isAiBooking("ai-booking-123")).toBe(true);
    expect(isAiBooking("ai-call-123")).toBe(false);
    expect(isAiBooking("fb-lead-1")).toBe(false);
    expect(isAiBooking(null)).toBe(false);
  });

  it("reads the town, state and zip from the address the map matched", () => {
    expect(matchedAddressParts("1243 FISKER TRCE, MILTON, GA, 30004")).toEqual({ city: "Milton", region: "GA", postal_code: "30004" });
    expect(matchedAddressParts("10 OAK ST, NORTH LITTLE ROCK, AR, 72114")).toEqual({ city: "North Little Rock", region: "AR", postal_code: "72114" });
    expect(matchedAddressParts("10 Downing Street, London, United Kingdom")).toEqual({});
    expect(matchedAddressParts(null)).toEqual({});
  });

  it("writes the address on one line, leaving out what isn't there", () => {
    expect(oneLineAddress({ line1: "1243 Fisker Trace", city: "Milton", region: "GA", postal_code: "30004" })).toBe("1243 Fisker Trace, Milton, GA 30004");
    expect(oneLineAddress({ line1: "1243 Fisker Trace", line2: null, city: null, region: "GA", postal_code: null })).toBe("1243 Fisker Trace, GA");
    expect(oneLineAddress({})).toBe("");
  });
});

describe("the street on file and the street the map matched", () => {
  it("are the same street however it's written", () => {
    const same: Array<[string, string]> = [
      ["1243 Fisker Trace", "FISKER TRCE"],
      ["15745 Burdette Court, Milton", "Burdette Ct"],
      ["15745 Burdette, Milton", "BURDETTE CT"],
      ["10 North Main Street", "N MAIN ST"],
      ["123 Main St", "N MAIN ST"],
      ["10 N. Main St.", "Main Street North"],
      ["400 Venue Way", "Venue Way"],
      ["1243 Fisker Trace Milton GA 30004", "FISKER TRCE"],
      ["12-14 Old Mill Rd.", "OLD MILL RD"],
      ["100 First Street", "1ST ST"],
      ["100 1st Street", "First Street"],
      ["12 Saint Johns Rd", "ST JOHNS RD"],
      ["12 St Johns Rd", "Saint Johns Road"],
      ["5 Fort Mountain Rd", "FT MOUNTAIN RD"],
      ["5 O'Neal Rd", "ONEAL RD"],
      ["5 McGinnis Ferry Rd", "MC GINNIS FERRY RD"],
      ["5 Main Terr", "MAIN TER"],
      ["5 Hwy 9", "GA-9"],
      ["Apt 4, 123 Main St", "MAIN ST"],
      ["123 Main St Apt 4", "MAIN ST"],
      ["1 Hickory Springs", "HICKORY SPGS"],
      ["1 Eagle Overlook", "EAGLE OVLK"],
      ["1 Ridge Rd", "RIDGE RD"],
      ["5 Lake Forest Dr", "LK FOREST DR"],
      ["1243 Fisker Trace Johns Creek GA 30097", "FISKER TRCE"],
      ["15745 Burdette Court Milton GA 30004", "BURDETTE CT"],
    ];
    for (const [onFile, onMap] of same) expect([onFile, onMap, sameStreet(onFile, onMap)]).toEqual([onFile, onMap, true]);
  });

  it("aren't when the name is spelled another way", () => {
    expect(sameStreet("15745 Burdett Court", "BURDETTE CT")).toBe(false);
    expect(sameStreet("1243 Fisker Trace", "FISHER TRCE")).toBe(false);
    expect(sameStreet("15745 Burdett Court Milton GA 30004", "BURDETTE CT")).toBe(false);
  });

  it("aren't when it's another kind of street, or north and south", () => {
    expect(sameStreet("1243 Fisker Drive", "FISKER TRCE")).toBe(false);
    expect(sameStreet("100 Bethany Bend", "Bethany Road")).toBe(false);
    expect(sameStreet("5 Hickory Springs Dr", "Hickory Hill Drive")).toBe(false);
    expect(sameStreet("5 North St", "SOUTH ST")).toBe(false);
    // Spelled alike all the same: the office is asked to check.
    expect(streetsAlike("1243 Fisker Drive", "FISKER TRCE")).toBe(true);
  });

  it("count as the same when there's nothing to compare", () => {
    expect(sameStreet("1243 Fisker Trace", null)).toBe(true);
    expect(sameStreet(null, "FISKER TRCE")).toBe(true);
    expect(sameStreet("", "")).toBe(true);
  });

  it("are alike when spelled nearly the same, not when it's another street altogether", () => {
    expect(streetsAlike("15745 Burdett Court", "BURDETTE CT")).toBe(true);
    expect(streetsAlike("1243 Fisker Trace", "Fisher Trace")).toBe(true);
    expect(streetsAlike("1243 Fisker Trace Milton GA", "FISHER TRCE")).toBe(true);
    expect(streetsAlike("100 Zzyzzogle Court", "Edinburgh Court")).toBe(false);
    expect(streetsAlike("12 Oak St", "Elm St")).toBe(false);
    expect(streetsAlike("12 Oak St", null)).toBe(false);
  });

  it("make the note that goes on the request", () => {
    expect(addressSpellingNote("15745 Burdette Ct")).toBe('The map spells this street "15745 Burdette Ct": check the spelling with the customer.');
  });
});

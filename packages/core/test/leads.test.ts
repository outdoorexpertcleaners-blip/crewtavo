/**
 * Leads sent in by Zapier from Facebook Lead Ads (leads.ts): field names read loosely, the brand
 * required, a phone or email required, and the request's title and details. Every name here is made up.
 */
import { describe, expect, it } from "vitest";
import { inboundLeadDetails, inboundLeadTitle, leadBrand, readInboundLead } from "../src/leads";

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
});

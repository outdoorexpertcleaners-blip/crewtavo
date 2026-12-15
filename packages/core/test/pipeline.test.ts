import { describe, expect, it } from "vitest";
import { LEAD_STAGES, PIPELINE_STAGES, isLeadStage, onlyOpenRequest, quoteBrand, quoteBrandKnown, quoteStage, requestBrand, requestBrandKnown, requestStage, stageLabel } from "../src/pipeline";

describe("the sales board's stages", () => {
  it("are GoHighLevel's, in its order", () => {
    expect(PIPELINE_STAGES.map((s) => s.label)).toEqual([
      "Inbound Lead",
      "Hot Inbound Lead",
      "Reached Out (Sent Text)",
      "In Person Estimate Booked",
      "Remote Quote Needed",
      "Quote Sent-Pending Approval",
      "Closed-Won",
      "Closed-Lost",
      "Job Completed",
    ]);
    expect(LEAD_STAGES).toEqual(PIPELINE_STAGES.slice(0, 5).map((s) => s.key));
    expect(stageLabel("quote_sent")).toBe("Quote Sent-Pending Approval");
  });

  it("knows a lead stage", () => {
    expect(isLeadStage("hot")).toBe(true);
    expect(isLeadStage("won")).toBe(false);
    expect(isLeadStage(null)).toBe(false);
  });
});

describe("where a request sits", () => {
  it("follows its status until the office moves it", () => {
    expect(requestStage({ status: "new" })).toBe("inbound");
    expect(requestStage({ status: "new", stage: null })).toBe("inbound");
    expect(requestStage({ status: "assessment_scheduled" })).toBe("estimate_booked");
    expect(requestStage({ status: "assessment_complete" })).toBe("estimate_booked");
  });

  it("is where the office moved it", () => {
    expect(requestStage({ status: "new", stage: "reached_out" })).toBe("reached_out");
    expect(requestStage({ status: "assessment_scheduled", stage: "remote_quote" })).toBe("remote_quote");
  });

  it("ignores a stage that isn't a lead stage", () => {
    expect(requestStage({ status: "new", stage: "won" })).toBe("inbound");
  });

  it("is off the board once it's quoted, a job or archived", () => {
    for (const status of ["quoted", "converted", "archived"]) expect(requestStage({ status, stage: "hot" })).toBeNull();
  });
});

describe("where a quote sits", () => {
  it("keeps a draft with its lead", () => {
    expect(quoteStage({ status: "draft" })).toBe("estimate_booked");
    expect(quoteStage({ status: "draft", requestStage: "hot" })).toBe("estimate_booked");
    expect(quoteStage({ status: "draft", requestStage: "remote_quote" })).toBe("remote_quote");
  });

  it("follows its status after that", () => {
    expect(quoteStage({ status: "sent" })).toBe("quote_sent");
    expect(quoteStage({ status: "changes_requested" })).toBe("quote_sent");
    expect(quoteStage({ status: "approved" })).toBe("won");
    expect(quoteStage({ status: "converted", jobStatus: "active" })).toBe("won");
    expect(quoteStage({ status: "converted", jobStatus: "requires_invoicing" })).toBe("won");
    expect(quoteStage({ status: "converted", jobStatus: "completed" })).toBe("completed");
    expect(quoteStage({ status: "converted" })).toBe("won");
    expect(quoteStage({ status: "lost" })).toBe("lost");
    expect(quoteStage({ status: "archived" })).toBeNull();
  });
});

describe("which brand", () => {
  it("a quote is: the office's choice, else from its lines", () => {
    expect(quoteBrand({ lines: [{ name: "House Washing" }] })).toBe("washing");
    expect(quoteBrand({ lines: [{ name: "Basic Roofline Package" }] })).toBe("lights");
    expect(quoteBrand({ brand: "lights", lines: [{ name: "House Washing" }] })).toBe("lights");
    expect(quoteBrand({ brand: "washing", lines: [{ name: "Wreaths" }] })).toBe("washing");
    expect(quoteBrand({ brand: "other", lines: [{ name: "Wreaths" }] })).toBe("lights");
  });

  it("a request is: the office's choice, else its quote's, else its title's", () => {
    expect(requestBrand({ title: "House wash" })).toBe("washing");
    expect(requestBrand({ title: "Christmas lights" })).toBe("lights");
    expect(requestBrand({ title: "House wash", quoteBrand: "lights" })).toBe("lights");
    expect(requestBrand({ brand: "washing", title: "Christmas lights", quoteBrand: "lights" })).toBe("washing");
  });
});

describe("a brand only when something says it (for the safety lock)", () => {
  it("takes the office's pick, else the quote's lines", () => {
    expect(quoteBrandKnown({ brand: "lights", lines: [] })).toBe("lights");
    expect(quoteBrandKnown({ brand: null, lines: [{ name: "Bush Lighting Package" }] })).toBe("lights");
    expect(quoteBrandKnown({ brand: null, lines: [{ name: "House Washing" }] })).toBe("washing");
  });

  it("is null for a quote with no brand and no lines, where quoteBrand guesses washing", () => {
    expect(quoteBrand({ brand: null, lines: [] })).toBe("washing");
    expect(quoteBrandKnown({ brand: null, lines: [] })).toBeNull();
  });

  it("reads a request's pick, its quote, or a Christmas lights title, and is null otherwise", () => {
    expect(requestBrandKnown({ brand: "washing", title: "Christmas lights" })).toBe("washing");
    expect(requestBrandKnown({ brand: null, title: "Estimate", quoteBrand: "lights" })).toBe("lights");
    expect(requestBrandKnown({ brand: null, title: "Christmas lights for the front" })).toBe("lights");
    expect(requestBrand({ brand: null, title: "Estimate request" })).toBe("washing");
    expect(requestBrandKnown({ brand: null, title: "Estimate request" })).toBeNull();
  });
});

describe("the request a new quote is for", () => {
  it("is the client's only open request", () => {
    const lead = { id: "r1", status: "new" };
    expect(onlyOpenRequest([lead, { id: "r0", status: "quoted" }, { id: "r9", status: "archived" }])).toBe(lead);
    expect(onlyOpenRequest([{ id: "r2", status: "assessment_scheduled" }])?.id).toBe("r2");
    expect(onlyOpenRequest([{ id: "r3", status: "assessment_complete" }, { id: "r4", status: "converted" }])?.id).toBe("r3");
  });

  it("is none when there's no open request, or more than one", () => {
    expect(onlyOpenRequest([])).toBeNull();
    expect(onlyOpenRequest([{ id: "r0", status: "quoted" }])).toBeNull();
    expect(onlyOpenRequest([{ id: "r1", status: "new" }, { id: "r2", status: "assessment_scheduled" }])).toBeNull();
  });

  it("is none when the quote is for another of the client's properties", () => {
    const lead = { id: "r1", status: "new", property_id: "home" };
    expect(onlyOpenRequest([lead], "second-address")).toBeNull();
    expect(onlyOpenRequest([lead], "home")).toBe(lead);
    expect(onlyOpenRequest([lead], null)).toBe(lead);
    expect(onlyOpenRequest([{ id: "r2", status: "new", property_id: null }], "home")?.id).toBe("r2");
  });

  it("leaves out a request for the other brand", () => {
    const wash = { id: "w", status: "new", brand: "washing" };
    const lights = { id: "l", status: "new", brand: "lights" };
    expect(onlyOpenRequest([wash], null, { brand: "lights" })).toBeNull();
    expect(onlyOpenRequest([wash, lights], null, { brand: "lights" })).toBe(lights);
    expect(onlyOpenRequest([wash], null, { brand: null })).toBe(wash);
    expect(onlyOpenRequest([{ id: "n", status: "new", brand: null }], null, { brand: "lights" })?.id).toBe("n");
  });

  it("leaves out a request another live quote already answers", () => {
    const drafted = { id: "r1", status: "new", quotes: [{ id: "q1", status: "draft" }] };
    expect(onlyOpenRequest([drafted])).toBeNull();
    expect(onlyOpenRequest([drafted], null, { id: "q1" })).toBe(drafted);
    expect(onlyOpenRequest([{ id: "r2", status: "new", quotes: [{ id: "q2", status: "lost" }, { id: "q3", status: "archived" }] }])?.id).toBe("r2");
    const free = { id: "r3", status: "new", quotes: [] };
    expect(onlyOpenRequest([drafted, free])).toBe(free);
  });
});

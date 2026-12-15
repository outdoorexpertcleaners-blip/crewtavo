/**
 * Customer Factor's scheduling confirmation, as the owner wants it from the app: "Date & Time:
 * 8:00am to 12:00pm Wednesday, December 16, 2026:", the job's services listed, "we look forward to
 * serving you on Wednesday, December 16th", and a text "on Wednesday, December 16th between 8:00am and
 * 12:00pm". The words for the day and time (visitWords) and the services (visitServices).
 */
import { describe, expect, it } from "vitest";
import { clockTime, renderTemplate, variablesForTrigger, visitServices, visitWords } from "../src/automations";

const NY = "America/New_York";

describe("the visit's day and time in Customer Factor's words", () => {
  it("gives the range, the long date and the ordinal date in the business's time zone", () => {
    // 8am to noon in Atlanta (EST, UTC-5).
    expect(visitWords({ starts_at: "2026-12-16T13:00:00Z", ends_at: "2026-12-16T17:00:00Z" }, NY)).toEqual({
      date_long: "Wednesday, December 16, 2026",
      date_ordinal: "Wednesday, December 16th",
      time_range: "8:00am to 12:00pm",
      time_between: " between 8:00am and 12:00pm",
    });
  });

  it("takes the day where the business is, not in UTC", () => {
    // 9:30pm on the 31st in New York is already January 1st in UTC.
    const w = visitWords({ starts_at: "2027-01-01T02:30:00Z", ends_at: "2027-01-01T04:00:00Z" }, NY);
    expect(w.date_long).toBe("Thursday, December 31, 2026");
    expect(w.date_ordinal).toBe("Thursday, December 31st");
    expect(w.time_range).toBe("9:30pm to 11:00pm");
    // The same time on the US west coast is still the 31st, three hours earlier.
    expect(visitWords({ starts_at: "2027-01-01T02:30:00Z" }, "America/Los_Angeles").time_range).toBe("6:30pm");
    expect(visitWords({ starts_at: "2027-01-01T02:30:00Z" }, "UTC").date_ordinal).toBe("Friday, January 1st");
  });

  it("is just the start with no end time", () => {
    const w = visitWords({ starts_at: "2026-12-16T13:00:00Z", ends_at: null }, NY);
    expect(w.time_range).toBe("8:00am");
    expect(w.time_between).toBe(" at 8:00am");
  });

  it("has no time for an anytime visit, and the day on the schedule", () => {
    expect(visitWords({ starts_at: null, ends_at: null, scheduled_on: "2026-12-01" }, NY)).toEqual({
      date_long: "Tuesday, December 1, 2026",
      date_ordinal: "Tuesday, December 1st",
      time_range: "",
      time_between: "",
    });
  });

  it("is empty for a visit with no day", () => {
    expect(visitWords({ starts_at: null, scheduled_on: null }, NY)).toEqual({ date_long: "", date_ordinal: "", time_range: "", time_between: "" });
  });

  it("says the right ordinal for every kind of day", () => {
    const on = (day: string) => visitWords({ scheduled_on: `2026-12-${day}` }, NY).date_ordinal.split(" ").pop();
    expect(["01", "02", "03", "04", "11", "12", "13", "21", "22", "23", "24", "30", "31"].map(on)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "24th", "30th", "31st",
    ]);
  });

  it("writes noon, midnight and half hours as Customer Factor did", () => {
    expect(clockTime("2026-12-16T17:00:00Z", NY)).toBe("12:00pm");
    expect(clockTime("2026-12-16T05:00:00Z", NY)).toBe("12:00am");
    expect(clockTime("2026-12-16T19:30:00Z", NY)).toBe("2:30pm");
  });

  it("goes by daylight saving time in summer", () => {
    // EDT, UTC-4.
    expect(visitWords({ starts_at: "2026-07-01T12:00:00Z", ends_at: "2026-07-01T16:00:00Z" }, NY).time_range).toBe("8:00am to 12:00pm");
  });
});

describe("the job's services", () => {
  it("lists each service with its description, and their names for a text", () => {
    const lines = [
      { name: "House Washing", description: "Soft wash siding, soffits and gutters.", unit_price: 450 },
      { name: "Window Cleaning", description: null, unit_price: "200.00" },
    ];
    expect(visitServices(lines, "Job")).toEqual({
      services: "• House Washing - Soft wash siding, soffits and gutters.\n• Window Cleaning",
      service_names: "House Washing, Window Cleaning",
    });
  });

  it("keeps a description's lines together under its service", () => {
    const { services } = visitServices([{ name: "Roof Cleaning", description: "Line one\r\n\r\n\n  Line two  \n" }], "Job");
    expect(services).toBe("• Roof Cleaning - Line one\nLine two");
    // No blank line inside: the email keeps the whole list as one paragraph.
    expect(services).not.toMatch(/\n\s*\n/);
  });

  it("turns a description's own bullets into dashes, so they don't read as more services", () => {
    const roofline = { name: "Basic Roofline Package", description: "• Roofline & gutter lighting.\n• Includes timers, clips and takedown." };
    expect(visitServices([roofline, { name: "Wreaths" }], "Job").services).toBe(
      "• Basic Roofline Package\n- Roofline & gutter lighting.\n- Includes timers, clips and takedown.\n• Wreaths",
    );
  });

  it("leaves out a discount", () => {
    const lines = [{ name: "Driveway Cleaning", unit_price: 150 }, { name: "Promo: WINTER", description: "10% off", unit_price: -15 }];
    expect(visitServices(lines, "Job").service_names).toBe("Driveway Cleaning");
  });

  it("is the visit's title when there are no services (an assessment)", () => {
    expect(visitServices([], "Estimate visit")).toEqual({ services: "• Estimate visit", service_names: "Estimate visit" });
  });

  it("leaves markup as typed: the email escapes the message", () => {
    expect(visitServices([{ name: "<b>Gutters</b> & more" }], "Job").services).toBe("• <b>Gutters</b> & more");
  });
});

describe("the scheduling confirmation's text", () => {
  const TEXT = "Hi {{client.first_name}}, this is {{brand.name}} confirming your {{service_names}} on {{date_ordinal}}{{time_between}}. Please move items away from the work areas before we arrive. Questions? Call 404-434-9990.";
  const base = { client: { first_name: "Jane" }, brand: { name: "Outdoor Expert Cleaners" }, ...visitServices([{ name: "House Washing" }, { name: "Window Cleaning" }], "Job") };

  it("reads well with a time range", () => {
    const vars = { ...base, ...visitWords({ starts_at: "2026-12-16T13:00:00Z", ends_at: "2026-12-16T17:00:00Z" }, NY) };
    expect(renderTemplate(TEXT, vars)).toBe(
      "Hi Jane, this is Outdoor Expert Cleaners confirming your House Washing, Window Cleaning on Wednesday, December 16th between 8:00am and 12:00pm. Please move items away from the work areas before we arrive. Questions? Call 404-434-9990.",
    );
  });

  it("reads well with only a start, and with no time", () => {
    const start = { ...base, ...visitWords({ starts_at: "2026-12-16T13:00:00Z" }, NY) };
    expect(renderTemplate(TEXT, start)).toContain("on Wednesday, December 16th at 8:00am. Please");
    const anytime = { ...base, ...visitWords({ scheduled_on: "2026-12-16" }, NY) };
    expect(renderTemplate(TEXT, anytime)).toContain("on Wednesday, December 16th. Please");
  });

  it("offers the new tokens on a visit's rules", () => {
    const tokens = variablesForTrigger("visit.scheduled").map((v) => v.token);
    for (const t of ["time_range", "time_between", "date_long", "date_ordinal", "services", "service_names"]) expect(tokens).toContain(t);
    expect(variablesForTrigger("job.created").map((v) => v.token)).not.toContain("services");
  });
});

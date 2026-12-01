/**
 * The website quote form's own questions (forms.ts): "How did you hear about us?" (a new client's
 * lead source), "What would you like cleaned?" (the request's title) and residential or commercial;
 * where the visitor came from (the page and the ad's link words, passed on by the embed script);
 * and how the form looks on the business's website. Every name here is made up.
 */
import { describe, expect, it } from "vitest";
import {
  cleanTracking, formExtras, formFontStack, formFontUrl, formLook, formRequestTitle, HEARD_ABOUT_OPTIONS, missingExtras, normalizeIntakeForm, otherAnswer,
  SERVICE_OPTIONS, SPECIAL_QUESTIONS, trackingLines,
} from "../src/forms";

const questions = [
  { ...SPECIAL_QUESTIONS.services, type: "services", options: [...SERVICE_OPTIONS] },
  { ...SPECIAL_QUESTIONS.client_type, type: "client_type", options: ["Residential", "Commercial"] },
  { key: "details", label: "Anything else?", type: "long_text", required: false },
  { ...SPECIAL_QUESTIONS.heard_about, type: "heard_about", options: [...HEARD_ABOUT_OPTIONS] },
];

describe("the quote form's own questions", () => {
  it("are saved like any question, one of each a form", () => {
    const form = normalizeIntakeForm({ name: "Free Pressure Washing Quote", zips: [], questions });
    expect(form.questions.map((q) => [q.key, q.type])).toEqual([
      ["what_would_you_like_cleaned", "services"], ["residential_or_commercial", "client_type"], ["details", "long_text"], ["how_did_you_hear_about_us", "heard_about"],
    ]);
    expect(form.questions[3]!.options).toEqual([...HEARD_ABOUT_OPTIONS]);
    expect(() => normalizeIntakeForm({ name: "Twice", zips: [], questions: [...questions, { label: "Where from?", type: "heard_about", options: ["Google"] }] })).toThrow("only once");
    expect(() => normalizeIntakeForm({ name: "No list", zips: [], questions: [{ label: "Heard?", type: "heard_about", options: [] }] })).toThrow("need options");
    expect(() => normalizeIntakeForm({ name: "One kind", zips: [], questions: [{ label: "Kind", type: "client_type", options: ["Residential"] }] })).toThrow("two choices");
  });

  it("read the answers: the lead source, what to clean in the form's order, and the kind of place", () => {
    const answers = {
      what_would_you_like_cleaned: ["Roof cleaning", "House washing", "Other: boat dock", "Made up"],
      residential_or_commercial: "Commercial",
      how_did_you_hear_about_us: "nextdoor",
    };
    expect(formExtras(questions, answers)).toEqual({ heardAbout: "Nextdoor", services: ["Roof cleaning", "House washing", "Other: boat dock"], clientType: "Commercial" });
    expect(formExtras(questions, { how_did_you_hear_about_us: "Other:   my   neighbor's blog " }).heardAbout).toBe("Other: my neighbor's blog");
    // Only the question's own choices count: nothing made up becomes a lead source.
    expect(formExtras(questions, { how_did_you_hear_about_us: "<script>" }).heardAbout).toBeNull();
    expect(formExtras([], answers)).toEqual({ heardAbout: null, services: [], clientType: null });
    expect(otherAnswer("")).toBe("Other");
  });

  it("say which required ones weren't answered", () => {
    expect(missingExtras(questions, {})).toEqual(["What would you like cleaned?", "Is this a home or a business?", "How did you hear about us?"]);
    expect(missingExtras(questions, { what_would_you_like_cleaned: ["Windows"], residential_or_commercial: "Residential", how_did_you_hear_about_us: "Truck" })).toEqual([]);
  });

  it("name the request after what they want cleaned", () => {
    expect(formRequestTitle("Free Pressure Washing Quote", { services: ["House washing", "Driveway & sidewalks"], clientType: "Residential" })).toBe("House washing, Driveway & sidewalks");
    expect(formRequestTitle("Free Pressure Washing Quote", { services: ["Windows"], clientType: "Commercial" })).toBe("Commercial: Windows");
    expect(formRequestTitle("Free Pressure Washing Quote", { services: [], clientType: null })).toBe("Free Pressure Washing Quote");
  });
});

describe("where the visitor came from", () => {
  it("keeps the page without its query, the campaign words and the click ids", () => {
    const t = cleanTracking({
      page: "https://www.example-wash.test/contact-us?name=Jane&phone=555#form", utm_source: " facebook ", utm_medium: "paid", utm_campaign: "Spring\nwash", gclid: "abc123", other: "dropped",
    });
    expect(t).toEqual({ page: "https://www.example-wash.test/contact-us", utm_source: "facebook", utm_medium: "paid", utm_campaign: "Spring wash", gclid: "abc123" });
    expect(cleanTracking({ page: "javascript:alert(1)" })).toEqual({});
    expect(cleanTracking("nonsense")).toEqual({});
    expect(trackingLines(t)).toEqual([
      "Sent from this page: https://www.example-wash.test/contact-us",
      "Ad or campaign link: source facebook, medium paid, campaign Spring wash",
      "Came from a Google Ads click (gclid abc123)",
    ]);
    expect(trackingLines({})).toEqual([]);
  });
});

describe("how a form looks", () => {
  it("keeps a color, one of the fonts and a short line, and drops the rest", () => {
    expect(formLook({ accent: "#005dc8", font: "Jost", header: "We'll get back to you within 24 hours." })).toEqual({ accent: "#005DC8", font: "Jost", header: "We'll get back to you within 24 hours." });
    expect(formLook({ accent: "blue; background:url(x)", font: "Comic Sans", header: "  " })).toEqual({ accent: null, font: null, header: null });
    expect(formLook(null)).toEqual({ accent: null, font: null, header: null });
    expect(formFontStack("Jost")).toMatch(/^"Jost", ui-sans-serif, system-ui/);
    expect(formFontUrl("Open Sans")).toBe("https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;500;600;700;800&display=swap");
  });
});

/**
 * Review bonuses (src/reviewCredits.ts): the bonus setting, weeks of reviews, who earned a review by
 * default (the customer's latest job's crew in the 60 days before it, or nobody), matching a Google
 * reviewer to a customer by name, each person's bonus, the crew's own line, and the payroll read.
 */
import { describe, expect, it } from "vitest";
import {
  bonusTotals,
  DEFAULT_REVIEW_BONUS,
  firstName,
  latestJobCrew,
  matchClientByName,
  needsCredit,
  ownReviews,
  payrollCredits,
  reviewBonus,
  reviewDay,
  reviewsIn,
  shortText,
  sourceLabel,
  weeklyCounts,
  type CreditReview,
  type CrewVisit,
} from "../src/reviewCredits";

const review = (over: Partial<CreditReview> & { id: string }): CreditReview => ({ kind: "logged", day: "2026-12-02", rating: 5, reviewer: "Ann Ray", clientId: null, clientName: null, text: null, source: "google", credited: [], ...over });

describe("the bonus setting", () => {
  it("is $10 unless the business set another", () => {
    expect(DEFAULT_REVIEW_BONUS).toBe(10);
    expect(reviewBonus({})).toBe(10);
    expect(reviewBonus(null)).toBe(10);
    expect(reviewBonus({ review_bonus: 25 })).toBe(25);
    expect(reviewBonus({ review_bonus: "15.5" })).toBe(15.5);
    expect(reviewBonus({ review_bonus: 0 })).toBe(0);
    expect(reviewBonus({ review_bonus: -5 })).toBe(10);
    expect(reviewBonus({ review_bonus: 5000 })).toBe(10);
    expect(reviewBonus({ review_bonus: "lots" })).toBe(10);
  });
});

describe("weeks of reviews", () => {
  it("counts the last 8 Monday-to-Sunday weeks, oldest first", () => {
    const reviews = [review({ id: "a", day: "2026-11-30" }), review({ id: "b", day: "2026-12-06" }), review({ id: "c", day: "2026-11-29" }), review({ id: "d", day: "2026-10-01" })];
    const weeks = weeklyCounts(reviews, "2026-12-02");
    expect(weeks).toHaveLength(8);
    expect(weeks.at(-1)).toEqual({ from: "2026-11-30", to: "2026-12-06", count: 2 });
    expect(weeks.at(-2)).toEqual({ from: "2026-11-23", to: "2026-11-29", count: 1 });
    expect(weeks[0]!.from).toBe("2026-10-12");
    expect(weeks.reduce((s, w) => s + w.count, 0)).toBe(3);
  });

  it("lists a week's reviews newest first", () => {
    const list = reviewsIn([review({ id: "a", day: "2026-11-30" }), review({ id: "b", day: "2026-12-03" }), review({ id: "c", day: "2026-12-08" })], "2026-11-30", "2026-12-06");
    expect(list.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("dates a Google review by the company's day it was posted", () => {
    // 11:30pm in Georgia on Sunday is already Monday in London.
    expect(reviewDay("2026-12-07T04:30:00Z", "America/New_York")).toBe("2026-12-06");
  });
});

describe("who earned it, by default", () => {
  const crews = new Map([["blue", ["mike", "jose"]]]);
  const v = (over: Partial<CrewVisit> & { id: string }): CrewVisit => ({ jobId: "j1", day: "2026-11-28", status: "completed", kind: "job", crewId: null, assignees: [], ...over });

  it("is everyone who worked the customer's latest job: named on it, its crew, or clocked in", () => {
    const visits = [
      v({ id: "old", jobId: "j0", day: "2026-11-01", assignees: ["sam"] }),
      v({ id: "a", day: "2026-11-27", assignees: ["ana"] }),
      v({ id: "b", day: "2026-11-28", crewId: "blue" }),
    ];
    expect(latestJobCrew({ visits, crews, clocked: [{ visitId: "b", userId: "lee" }, { visitId: "old", userId: "kim" }], onDay: "2026-12-02" })).toEqual({ jobId: "j1", userIds: ["ana", "jose", "lee", "mike"] });
  });

  it("counts a job under way, but not one only scheduled, cancelled, an estimate visit, or after the review", () => {
    const visits = [
      v({ id: "a", jobId: "j1", day: "2026-11-20", assignees: ["ana"] }),
      v({ id: "b", jobId: "j2", day: "2026-12-01", status: "in_progress", assignees: ["bo"] }),
      v({ id: "c", jobId: "j3", day: "2026-12-02", status: "scheduled", assignees: ["cy"] }),
      v({ id: "d", jobId: "j4", day: "2026-12-02", status: "cancelled", assignees: ["di"] }),
      v({ id: "e", jobId: "j5", day: "2026-12-02", kind: "assessment", assignees: ["ed"] }),
      v({ id: "f", jobId: "j6", day: "2026-12-05", assignees: ["fi"] }),
    ];
    expect(latestJobCrew({ visits, crews, clocked: [], onDay: "2026-12-02" })).toEqual({ jobId: "j2", userIds: ["bo"] });
  });

  it("is nobody when the last job is more than 60 days before the review, or there's none", () => {
    expect(latestJobCrew({ visits: [v({ id: "a", day: "2026-10-02", assignees: ["ana"] })], crews, clocked: [], onDay: "2026-12-02" })).toBeNull();
    expect(latestJobCrew({ visits: [v({ id: "a", day: "2026-10-03", assignees: ["ana"] })], crews, clocked: [], onDay: "2026-12-02" })).toEqual({ jobId: "j1", userIds: ["ana"] });
    expect(latestJobCrew({ visits: [], crews, clocked: [], onDay: "2026-12-02" })).toBeNull();
  });

  it("leaves out people no longer on the team", () => {
    expect(latestJobCrew({ visits: [v({ id: "b", crewId: "blue" })], crews, clocked: [], onDay: "2026-12-02", active: new Set(["mike"]) })?.userIds).toEqual(["mike"]);
  });
});

describe("matching a reviewer to a customer", () => {
  const clients = [
    { id: "c1", display_name: "Ann Ray" },
    { id: "c2", display_name: "José  Núñez" },
    { id: "c3", display_name: "Bo Fox" },
    { id: "c4", display_name: "bo fox" },
  ];

  it("finds the one customer of that name, whatever its capitals, accents and spaces", () => {
    expect(matchClientByName("ann ray", clients)).toBe("c1");
    expect(matchClientByName("  ANN   RAY ", clients)).toBe("c1");
    expect(matchClientByName("Jose Nunez", clients)).toBe("c2");
  });

  it("matches nobody for two customers of that name, a near miss, or no name", () => {
    expect(matchClientByName("Bo Fox", clients)).toBeNull();
    expect(matchClientByName("Ann R.", clients)).toBeNull();
    expect(matchClientByName("Ann", clients)).toBeNull();
    expect(matchClientByName(null, clients)).toBeNull();
    expect(matchClientByName("", clients)).toBeNull();
  });
});

describe("bonuses", () => {
  const names = new Map([["mike", "Mike Lee"], ["ana", "Ana Ruiz"]]);

  it("pays each person credited the whole bonus for each review", () => {
    const reviews = [review({ id: "a", credited: ["mike", "ana"] }), review({ id: "b", credited: ["mike"] }), review({ id: "c", credited: [] })];
    expect(bonusTotals(reviews, 10, names)).toEqual([
      { userId: "mike", name: "Mike Lee", count: 2, amount: 20 },
      { userId: "ana", name: "Ana Ruiz", count: 1, amount: 10 },
    ]);
    expect(bonusTotals([review({ id: "a", credited: ["zed", "zed"] })], 12.5)).toEqual([{ userId: "zed", name: "Team member", count: 1, amount: 12.5 }]);
    expect(bonusTotals([], 10)).toEqual([]);
  });

  it("asks who earned a review nobody is credited with", () => {
    expect(needsCredit(review({ id: "a" }))).toBe(true);
    expect(needsCredit(review({ id: "a", credited: ["mike"] }))).toBe(false);
  });

  it("gives the crew their own count and bonus for the week", () => {
    const credits = [{ userId: "mike", day: "2026-11-30" }, { userId: "mike", day: "2026-12-06" }, { userId: "mike", day: "2026-12-07" }, { userId: "ana", day: "2026-12-01" }];
    expect(ownReviews(credits, "mike", { from: "2026-11-30", to: "2026-12-06" }, 10)).toEqual({ count: 2, amount: 20 });
    expect(ownReviews(credits, "nobody", { from: "2026-11-30", to: "2026-12-06" }, 10)).toEqual({ count: 0, amount: 0 });
  });
});

describe("words", () => {
  it("shortens a long review at a word", () => {
    expect(shortText("Great job!")).toBe("Great job!");
    const long = "They showed up on time and the house looks brand new, the driveway too. ".repeat(4);
    const short = shortText(long, 60);
    expect(short.length).toBeLessThanOrEqual(61);
    expect(short.endsWith("…")).toBe(true);
    expect(shortText(null)).toBe("");
  });

  it("names first names and sources", () => {
    expect(firstName("  Mike  Lee ")).toBe("Mike");
    expect(firstName(null)).toBe("");
    expect(sourceLabel("facebook")).toBe("Facebook");
    expect(sourceLabel("myspace")).toBe("Other");
  });
});

describe("the payroll read", () => {
  it("lists each person's reviews with the customer's first name only, most reviews first", () => {
    const members = [
      { userId: "mike", displayName: "Mike Lee", email: "mike@example.com" },
      { userId: "ana", displayName: "Ana Ruiz", email: null },
    ];
    const reviews = [
      review({ id: "b", day: "2026-12-03", rating: 4, clientName: "Ann Ray", credited: ["mike"], source: "facebook" }),
      review({ id: "a", day: "2026-12-01", kind: "google", reviewer: "Bo Fox", credited: ["mike", "ana"] }),
      review({ id: "c", day: "2026-12-02", credited: [] }),
    ];
    expect(payrollCredits(reviews, members)).toEqual([
      { user_id: "mike", display_name: "Mike Lee", first_name: "Mike", email: "mike@example.com", count: 2, reviews: [
        { date: "2026-12-01", stars: 5, customer_first_name: "Bo", source: "google" },
        { date: "2026-12-03", stars: 4, customer_first_name: "Ann", source: "facebook" },
      ] },
      { user_id: "ana", display_name: "Ana Ruiz", first_name: "Ana", email: null, count: 1, reviews: [{ date: "2026-12-01", stars: 5, customer_first_name: "Bo", source: "google" }] },
    ]);
  });
});

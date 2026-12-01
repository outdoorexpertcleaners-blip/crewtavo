/**
 * The Big Proposal's Proposal table lists the price's lines, then the optional add-ons not chosen
 * yet apart (proposalLines.ts). Before, an unchosen optional "Driveway Cleaning $1" was hidden until
 * the customer clicked Accept; Customer Factor's proposal showed it while reading.
 */
import { describe, expect, it } from "vitest";
import { proposalLines } from "../src/features/hub/proposalLines";

const line = (name: string, extra: { option_id?: string | null; optional?: boolean; selected?: boolean } = {}) => ({ name, ...extra });

describe("proposalLines", () => {
  it("puts an unchosen optional line under add-ons, not in the price", () => {
    const { included, addOns } = proposalLines([line("House Washing"), line("Driveway Cleaning", { optional: true, selected: false })], null);
    expect(included.map((l) => l.name)).toEqual(["House Washing"]);
    expect(addOns.map((l) => l.name)).toEqual(["Driveway Cleaning"]);
  });

  it("counts a chosen optional line in the price", () => {
    const { included, addOns } = proposalLines([line("House Washing"), line("Driveway Cleaning", { optional: true, selected: true })], null);
    expect(included.map((l) => l.name)).toEqual(["House Washing", "Driveway Cleaning"]);
    expect(addOns).toEqual([]);
  });

  it("hides lines on another option, optional or not", () => {
    const lines = [
      line("Every option"),
      line("Basic", { option_id: "a" }),
      line("Premium", { option_id: "b" }),
      line("Gutters on A", { option_id: "a", optional: true }),
      line("Gutters on B", { option_id: "b", optional: true }),
    ];
    const { included, addOns } = proposalLines(lines, "a");
    expect(included.map((l) => l.name)).toEqual(["Every option", "Basic"]);
    expect(addOns.map((l) => l.name)).toEqual(["Gutters on A"]);
  });
});

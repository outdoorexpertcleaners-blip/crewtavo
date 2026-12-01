/**
 * Which lines the Big Proposal's Proposal table shows (BigProposal.tsx, ProposalTable), in two lists:
 *
 * - `included`: the lines the price is made of today: every line that isn't optional, plus the
 *   optional ones already chosen. Total and Deposit Due add up to these.
 * - `addOns`: optional lines not chosen yet, shown under "Optional add-ons" with their price but
 *   marked as not in the total. Customer Factor's Big Proposal showed optional services while the
 *   customer read it; before this, they were hidden until the customer clicked Accept and reached the
 *   approval step, which is still where they're ticked.
 *
 * Both keep only lines on the option shown (a line with no option is on every option): a line on
 * another option belongs to a different version of the quote, so it stays hidden either way.
 */
import type { HubLine } from "./document";

export function proposalLines<L extends Pick<HubLine, "option_id" | "optional" | "selected">>(lines: readonly L[], optionId: string | null | undefined): { included: L[]; addOns: L[] } {
  const shown = lines.filter((l) => !l.option_id || l.option_id === optionId);
  return {
    included: shown.filter((l) => !l.optional || l.selected),
    addOns: shown.filter((l) => l.optional && !l.selected),
  };
}

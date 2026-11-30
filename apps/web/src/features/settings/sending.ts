/**
 * Settings → Sending as the API gives it (routes/sending.ts): each brand in test or live, whether
 * this site is locked in test mode, and for owners and admins the test list and what switching a
 * brand live would start sending. One query, shared by the settings page and the banner.
 */
import type { SendingMode } from "@crewtavo/core/sending";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { isSub, useSession } from "@/lib/session";

export interface SendingState {
  washing: SendingMode;
  lights: SendingMode;
  /** The test site (SENDING_LOCK=test): it can never be switched live. */
  locked: boolean;
  test_emails?: string[];
  test_phones?: string[];
  /** Who counts as the team (always gets messages), for owners and admins. */
  team?: { emails: string[]; phones: string[] };
  going_out?: {
    automations: Array<{ name: string; by: string[] }>;
    sequences: Array<{ name: string; brand: "washing" | "lights" | null }>;
    campaigns: Array<{ name: string }>;
  };
}

export const sendingKey = (companyId: string) => ["sending", companyId] as const;

/** The company's sending settings. Not for a sub: their screens don't send to customers. */
export function useSending() {
  const session = useSession();
  return useQuery({
    queryKey: sendingKey(session.company.id),
    queryFn: () => api.get<SendingState>("/settings/sending"),
    enabled: !isSub(session),
    staleTime: 60_000,
  });
}

/**
 * What the invoice page says when one of its menu actions is refused: Delete draft, Void, Mark as
 * sent, Move back to draft, Write off (and its Undo), Remove late fee.
 *
 * These are the times the database turns an action down with a sentence of its own, and the
 * sentence is the whole point. The usual case: an invoice that was sent (so a matching live Stripe
 * invoice was made) and then moved back to draft can't be deleted until Stripe has voided its copy,
 * a few minutes later (invoices_guard_delete, 20261018000911_stripe_money_followups.sql). The office
 * pressed Delete, the confirm closed, and the invoice stayed: without the database's reason on
 * screen that looks like the button did nothing.
 *
 * So each of these actions says it itself, in a toast titled with what didn't happen ("Couldn't
 * delete the draft") and the database's own reason underneath, kept on screen a little longer than
 * usual so there's time to read it. They're marked `meta.inline` so the app-wide handler
 * (lib/queryClient.ts) doesn't show a second, untitled toast for the same failure.
 *
 * A turned-away sign-in (401) is the one case that handler still works on for them: it refreshes
 * the sign-in, and when the person really is signed out it says so and sends them to sign in. But
 * when the refresh works, or can't get through, it stays quiet for an inline action, so it's said
 * here: the same title, with "That didn't go through. Try again." (or the no-connection message)
 * underneath. Waiting on refreshSignIn() here doesn't refresh twice: while one refresh is under
 * way, every caller gets the same answer (lib/api.ts).
 */
import { refreshSignIn } from "@/lib/api";
import { ApiError, errorMessage, isAuthError, OFFLINE, SESSION_EXPIRED } from "@/lib/errors";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";

/** Long enough to read the database's reason, which can run to two sentences. */
export const READ_MS = 10000;

/**
 * A refused invoice action, as a toast: `title` (already in the person's language, from t()) says
 * what didn't happen, and the description says why, in the database's or the server's own words.
 */
export function actionFailed(title: string) {
  return (error: unknown) => {
    if (isAuthError(error)) {
      // Signed out for good: the app-wide handler says so and sends them to sign in.
      if ((error as ApiError).code === SESSION_EXPIRED) return;
      void refreshSignIn().then((outcome) => {
        if (outcome !== "expired") toast.error(title, { description: outcome === "offline" ? t(OFFLINE) : t("That didn't go through. Try again."), duration: READ_MS });
      });
      return;
    }
    toast.error(title, { description: errorMessage(error), duration: READ_MS });
  };
}

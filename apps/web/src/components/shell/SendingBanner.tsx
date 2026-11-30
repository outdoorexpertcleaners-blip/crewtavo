/**
 * Across the office's screens while any brand is in test mode on this site (Settings → Sending): a
 * reminder that customers aren't hearing from the app, so nobody wonders why a quote or reminder
 * didn't reach one. Not for subs or field crew, whose screens don't send to customers by themselves.
 */
import { sendingBrandName, testBrands } from "@crewtavo/core/sending";
import { Link } from "react-router-dom";
import { hasRole, isSub, useSession } from "@/lib/session";
import { useSending } from "@/features/settings/sending";
import { t } from "@/lib/i18n";
import { Icon } from "../ui/Icon";

export function SendingBanner() {
  const session = useSession();
  const sending = useSending();
  if (isSub(session) || session.role === "field_crew" || !sending.data) return null;
  const testing = testBrands(sending.data);
  if (!testing.length) return null;
  const words = testing.length === 2
    ? t("Test mode: texts and emails only go to your test list and your team.")
    : t("{brand} is in test mode: its texts and emails only go to your test list and your team.", { brand: sendingBrandName(testing[0]!) });
  return (
    <div className="sending-banner" role="status">
      <Icon name="lock" size={14} />
      <span className="grow">
        {words}
        {sending.data.locked && ` ${t("This is the test site, so it stays that way.")}`}
      </span>
      {hasRole(session, "admin") && !sending.data.locked && <Link to="/settings?tab=sending">{t("Settings → Sending")}</Link>}
    </div>
  );
}

/**
 * Home. The owner and the office (owners, admins, office and estimators) get the daily glance
 * (glance/GlancePage.tsx): today's numbers, the schedule a crew at a time, sales against the month's
 * goal, follow-ups and money owed. The crew (crew leads and field crew) keep the home they had
 * (CrewHome.tsx): their day's visits and what needs them.
 */
import { useSession } from "@/lib/session";
import { CrewHome } from "./CrewHome";
import { seesGlance } from "./glance/data";
import { GlancePage } from "./glance/GlancePage";

export function HomePage() {
  const session = useSession();
  return seesGlance(session) ? <GlancePage /> : <CrewHome />;
}

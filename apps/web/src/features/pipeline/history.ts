/**
 * What Repeat clients and Rebook are worked out from (core salesDates.ts pastClients): every
 * finished job, every client's dated quotes, and who's busy now (an open lead or a job under way).
 * Read by the sales board's two history columns and the home page's "due for rebook" count, so both
 * count the same people.
 */
import { countsAsSale, doneOn, type ClientQuote, type DoneJob } from "@crewtavo/core/salesDates";
import { localDate } from "@crewtavo/core/time";
import { supabase } from "@/lib/api";
import { everyRow } from "@/lib/paging";

export async function loadPastClientInputs(companyId: string, tz: string): Promise<{ done: DoneJob[]; quotes: ClientQuote[]; busy: Set<string> }> {
  const db = supabase();
  const [jobs, quotes, requests] = await Promise.all([
    everyRow(() => db.from("jobs").select("id, client_id, title, status, created_at, client:clients(display_name, status), lines:job_line_items(name, quantity, unit_price), visits(completed_at)").eq("company_id", companyId).neq("status", "archived").eq("visits.status", "completed")),
    everyRow(() => db.from("quotes").select("id, client_id, status, source_id, created_at, sent_at, approved_at").eq("company_id", companyId).eq("is_template", false).neq("status", "archived").not("client_id", "is", null)),
    everyRow(() => db.from("requests").select("id, client_id").eq("company_id", companyId).in("status", ["new", "assessment_scheduled", "assessment_complete"])),
  ]);
  const done: DoneJob[] = [];
  // Someone with a lead open or a job under way isn't a client to win back.
  const busy = new Set<string>(requests.map((r) => r.client_id));
  for (const j of jobs) {
    if (!j.client || j.client.status === "archived") continue;
    if (j.status === "active") busy.add(j.client_id);
    // Finished work only: a done job, or the finished visits of one still going.
    if (j.status !== "completed" && j.status !== "requires_invoicing" && !j.visits.length) continue;
    const total = Math.round(j.lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unit_price), 0) * 100) / 100;
    done.push({ clientId: j.client_id, client: j.client.display_name, jobId: j.id, title: j.title, doneOn: doneOn(j, tz), total, services: j.lines.map((l) => l.name) });
  }
  // As on the board: the deals count, CF's estimates from June 1 on (the same sales) don't. A won deal
  // dated after someone's last job keeps them out of Rebook and Repeat until CF's job for it is done.
  const dated: ClientQuote[] = quotes.filter((q) => countsAsSale(q, tz)).map((q) => ({ clientId: q.client_id!, on: localDate(new Date(q.approved_at ?? q.sent_at ?? q.created_at), tz), status: q.status }));
  return { done, quotes: dated, busy };
}

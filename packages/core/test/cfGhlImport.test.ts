/**
 * Customer Factor + GoHighLevel, mirrored nightly (cfGhlImport.ts). The headers are exactly those
 * the business's nightly backup saves (CF's Import/Export screens and GHL's API v2, November 2026),
 * including CF's quirks: an estimate row one cell longer than the header, an upcoming job with no
 * invoice cell, 12/31/69 for an on-hold job, separate customer and prospect numbers. Every person,
 * number and address here is made up.
 */
import { describe, expect, it } from "vitest";
import {
  cfDate, cfEstimateLine, cfEstimateStatus, cfGhlFileName, cfMoney, cfPhone, missingCfGhlFiles, parseCfCsv, planCfGhlImport, priceListName, summarizeCfGhlPlan,
  type CfGhlExistingClient, type CfGhlFiles,
} from "../src/cfGhlImport";

const CUSTOMERS = ["Id", "Customer Name", "Company Name", "Salutation", "First Name", "Last Name", "Street Address", "Address 2", "City", "State", "Zip Code", "Home Phone", "Work Phone", "Cell Phone", "Fax", "Alt. Phone", "Alt. Contact", "Email", "Notes", "Marketing Method", "Date Added", "Star Rating", "Customer Type", "Referral", "Send Preference: Email", "Send Preference: Text"];
const HISTORY = ["Id", "Customer Name", "Company Name", "Salutation", "First Name", "Last Name", "Address", "Address 2", "City", "State", "Zip Code", "Home Phone", "Work Phone", "Cell Phone", "Fax", "Alt. Phone", "Alt. Contact", "Email", "Notes", "Marketing method", "Date Added", "Star Rating", "Customer Type", "Referral", "Sending Preference: Email", "Sending Preference: Text", "Job Date", "Job Type", "Job Details", "Price", "Assigned To", "Duration", "Job location", "Invoice Number", "Estimate Information", "Status"];
const PROSPECTS = ["Id", "Prospect Name", "Company Name", "Salutation", "First Name", "Last Name", "Street Address", "Address 2", "City", "State", "Zip Code", "Home Phone", "Work Phone", "Cell Phone", "Fax", "Email", "Marketing Method", "Date Prospect Added", "Estimate Information", "Status"];

const quote = (cell: string) => (/[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
const csv = (header: string[], rows: string[][]) => [header, ...rows].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n";

interface Person { id: string; name: string; first?: string; last?: string; street?: string; city?: string; zip?: string; home?: string; work?: string; cell?: string; alt?: string; email?: string; notes?: string; marketing?: string; added?: string; referral?: string }
/** A customer's 26 cells, as cf-customers.csv has them. */
const customerRow = (p: Person) => [p.id, p.name, "", "", p.first ?? p.name.split(" ")[0]!, p.last ?? "", p.street ?? "", "", p.city ?? "Milton", "GA", p.zip ?? "30004", p.home ?? "", p.work ?? "", p.cell ?? "", "", p.alt ?? "", "", p.email ?? "", p.notes ?? "", p.marketing ?? "", p.added ?? "01/05/24", "n/a", "", p.referral ?? "", "X", "X"];
/** The first 26 cells of a history row: the person again. */
const personCells = (p: Person) => customerRow(p);
/** A job service: 34 cells (the estimate's two left off), or 33 for an upcoming one with no invoice cell. */
const jobRow = (p: Person, date: string, type: string, price: string, invoice: string | null, details = "") =>
  [...personCells(p), date, type, details, price, "None", "", `${p.street ?? ""}, Milton, GA`, ...(invoice === null ? [] : [invoice])];
/** An estimate line: 37 cells, the estimate under "Status" and its status in one cell more. */
const estimateRow = (p: Person, estimate: string, status: string) => [...personCells(p), "", " ", "", "", "", "", "", "", "", estimate, status];
/** A prospect's 20 cells, or 18 with no estimate. */
const prospectRow = (p: Person, estimate?: string, status?: string) => {
  const base = [p.id, p.name, "", "", p.first ?? p.name.split(" ")[0]!, p.last ?? "", p.street ?? "", "", p.city ?? "Alpharetta", "GA", p.zip ?? "30005", p.home ?? "", p.work ?? "", p.cell ?? "", "", p.email ?? "", p.marketing ?? "", p.added ?? "02/10/25"];
  return estimate === undefined ? base : [...base, estimate, status ?? ""];
};

const ada: Person = { id: "424", name: "Ada Example", first: "Ada", last: "Example", street: "10 Test Way", cell: "404-555-0101", home: "770-555-0102", email: "ada@example.com", notes: "Gate code on file", marketing: "Google", added: "03/14/23", referral: "A neighbor" };
const ben: Person = { id: "425", name: "Ben Sample", street: "12 Test Way", home: "404-555-0103", email: "shared@example.com", added: "04/01/24" };
const cy: Person = { id: "426", name: "Cy Fixture", street: "14 Test Way", cell: "404-555-0104", email: "shared@example.com", added: "05/01/24" };
const dee: Person = { id: "424", name: "Dee Prospect", street: "20 Sample Rd", cell: "404-555-0105", email: "dee@example.com", marketing: "Facebook ", added: "09/22/26" };
const eve: Person = { id: "430", name: "Eve Lights", street: "30 Sample Rd", cell: "404-555-0106", added: "10/01/26" };
const gone: Person = { id: "431", name: "Gus Archived", street: "40 Sample Rd", cell: "404-555-0107" };

const contacts = [
  // Ada in GHL, with her CF ID written on her and the CF zap's tags.
  { id: "ghlAda", contactName: "ada example", phone: "+14045550101", email: "ada@example.com", tags: ["brand-washing", "efu-active", "job-scheduled"], dnd: false, dndSettings: {}, source: "Customer Factor", customFields: [{ id: "6pTaFTjVk9q8oj8FJi9v", value: "C424" }] },
  // Dee, found by phone; she texted STOP.
  { id: "ghlDee", contactName: "Dee P", phone: "+14045550105", email: null, tags: ['b-018. unsubscribed on sms - replied "stop"'], dnd: false, dndSettings: {}, source: "Facebook", customFields: [] },
  // Eve, by phone, on Do Not Disturb for texts.
  { id: "ghlEve", contactName: "Eve L", phone: "+14045550106", email: null, tags: ["brand-lights"], dnd: false, dndSettings: { SMS: { status: "active", message: "" } }, source: "Facebook", customFields: [] },
  // A Facebook lead who never reached CF.
  { id: "ghlFay", firstName: "Fay", lastName: "Newlead", phone: "+14045550108", email: "fay@example.com", tags: ["new fb lead"], dnd: false, dndSettings: {}, source: "Facebook", address: "50 Lead Ln", city: "Milton", state: "GA", postalCode: "30004", customFields: [] },
  // A lead with only an email shared by two CF customers: not anyone's, a lead of their own.
  { id: "ghlShared", contactName: "Shared Email", phone: null, email: "shared@example.com", tags: [], dnd: false, dndSettings: {}, source: null, customFields: [] },
  // Tests and records on their way out.
  { id: "ghlTest", contactName: "Test Person", phone: "+14045550199", email: "t@example.com", tags: ["test contact"], dnd: false, dndSettings: {}, source: "Test", customFields: [] },
  { id: "ghlGone", contactName: "Old Record", phone: "+14045550198", email: null, tags: ["delete-me"], dnd: false, dndSettings: {}, source: null, customFields: [] },
];
const WASH = "Z0btjmoPFIpKK50u0LdK";
const LIGHTS = "76ekPkjF8XzWkXiaWRZQ";
const deals = [
  { id: "oFayLead", contactId: "ghlFay", pipelineId: WASH, pipelineStageId: "83ffaae9-d5c3-4177-8e14-ea6d68530610", status: "open", monetaryValue: 450, source: "Facebook Ad", createdAt: "2026-11-20T15:00:00.000Z" },
  { id: "oDeeQuote", contactId: "ghlDee", pipelineId: WASH, pipelineStageId: "7d96d794-d78d-4c40-83f7-2482ed2d3442", status: "open", monetaryValue: 700, source: "Facebook", createdAt: "2026-09-22T15:00:00.000Z" },
  { id: "oEveHot", contactId: "ghlEve", pipelineId: LIGHTS, pipelineStageId: "stage-renamed", status: "open", monetaryValue: 0, source: "Facebook", createdAt: "2026-10-01T15:00:00.000Z" },
  { id: "oAdaWon", contactId: "ghlAda", pipelineId: WASH, pipelineStageId: "745d18cb-c24f-4241-9b4d-f2acb570e6b7", status: "won", monetaryValue: 450, source: "Repeat", createdAt: "2025-06-01T15:00:00.000Z" },
  { id: "oTest", contactId: "ghlTest", pipelineId: WASH, pipelineStageId: "83ffaae9-d5c3-4177-8e14-ea6d68530610", status: "open", monetaryValue: 1, source: "Test", createdAt: "2026-11-01T15:00:00.000Z" },
];
const dealsCsv = csv(["id", "name", "pipeline", "stage", "status", "value", "source", "contactId", "contactName", "contactPhone", "contactEmail", "createdAt", "updatedAt", "lastStageChangeAt", "lastStatusChangeAt"], [
  ["oEveHot", "Eve L", "Leads --> Sales Pipeline (copy) Christmas", "Hot Inbound Lead", "open", "0", "Facebook", "ghlEve", "Eve L", "+14045550106", "", "", "", "", ""],
]);

function files(): CfGhlFiles {
  return {
    "cf-customers.csv": csv(CUSTOMERS, [customerRow(ada), customerRow(ben), customerRow(cy)]),
    "cf-customers-jobs-estimates.csv": csv(HISTORY, [
      // Two services one day: one job. Then a later visit, an on-hold job and an upcoming one.
      jobRow(ada, "06/03/25", "House Washing", "450.00", "1201", "Soft wash, all sides"),
      jobRow(ada, "06/03/25", "EXTERIOR WINDOW CLEANING", "180.00", "1201"),
      jobRow(ada, "05/20/26", "Driveway Cleaning", "200.00", ""),
      jobRow(ada, "12/31/69", "Roof Cleaning", "600.00", ""),
      jobRow(ada, "05/22/27", "Exterior Window Cleaning", "250.00", null),
      // Her estimates: three lines on one day, accepted, and a pending one later.
      estimateRow(ada, "05/01/25 House Washing 450.00", "Accepted & Schedulded"),
      estimateRow(ada, "05/01/25 Window Cleaning       dfdfd 180.00", "Accepted & Schedulded"),
      estimateRow(ada, "05/01/25 Wreath 95.00", "Accepted & Schedulded"),
      estimateRow(ada, "11/02/26 Roof Cleaning 1200.00", "Pending Sent & Viewed"),
      jobRow(ben, "07/04/24", "Deck Cleaning", "300.00", "1100"),
      estimateRow(cy, "08/08/24 Gutter Cleaning 150.00", "Declined"),
    ]),
    "cf-prospects.csv": csv(PROSPECTS, [
      prospectRow(dee, "09/22/26 House Washing 700.00", "Pending Sent Only"),
      prospectRow(dee, "09/22/26 Driveway Cleaning 0", "Pending Sent Only"),
      prospectRow(eve),
    ]),
    "cf-customers-archived.csv": csv(HISTORY, [estimateRow(gone, "04/04/24 House Washing 300.00", "Open")]),
    "cf-prospects-archived.csv": csv(PROSPECTS, [prospectRow({ id: "500", name: "Old Prospect", cell: "404-555-0109" }, "01/02/23 Roof Cleaning 400.00", "Closed")]),
    "ghl-contacts.json": JSON.stringify(contacts),
    "ghl-opportunities.json": JSON.stringify(deals),
    "ghl-opportunities.csv": dealsCsv,
  };
}

const PRICES = ["House Washing", "Exterior Window Cleaning", "Driveway Cleaning", "Roof Cleaning", "Deck Cleaning"];
const plan = (existing: CfGhlExistingClient[] = [], f = files()) => planCfGhlImport(f, { today: "2026-11-30", priceList: PRICES, existing });
const client = (p: ReturnType<typeof plan>, source: string) => p.clients.find((c) => c.source_id === source)!;

describe("cells", () => {
  it("reads CSV with quotes, commas and new lines in cells, and Windows line ends", () => {
    expect(parseCfCsv('a,b\r\n"x, y","line 1\nline 2"\r\n"say ""hi""",\r\n')).toEqual([["a", "b"], ["x, y", "line 1\nline 2"], ['say "hi"', ""]]);
  });

  it("reads CF's dates, with 12/31/69 as no date", () => {
    expect(cfDate("11/25/25")).toBe("2025-11-25");
    expect(cfDate("1/5/2026")).toBe("2026-01-05");
    expect(cfDate("12/31/69")).toBeNull();
    expect(cfDate("02/30/25")).toBeNull();
    expect(cfDate("")).toBeNull();
  });

  it("reads money and phones as CF writes them", () => {
    expect(cfMoney("1,250.00")).toBe(1250);
    expect(cfMoney("-45.5")).toBe(-45.5);
    expect(cfMoney("n/a")).toBeNull();
    expect(cfPhone("404-555-0101")).toBe("+14045550101");
    expect(cfPhone("4045550101-4045550102-cell")).toBe("+14045550101");
    expect(cfPhone("404-555-010")).toBeNull();
    expect(cfPhone("")).toBeNull();
  });

  it("reads an estimate line: its day, job type and price", () => {
    expect(cfEstimateLine("11/25/25 Window Cleaning       dfdfd 180.00")).toEqual({ date: "2025-11-25", jobType: "Window Cleaning dfdfd", price: 180 });
    expect(cfEstimateLine("11/25/25 Basic Roofline Package (Front) 1500.00")).toEqual({ date: "2025-11-25", jobType: "Basic Roofline Package (Front)", price: 1500 });
    expect(cfEstimateLine("11/25/25 Tree Wrap")).toEqual({ date: "2025-11-25", jobType: "Tree Wrap", price: null });
    expect(cfEstimateLine("House Washing 100")).toBeNull();
  });

  it("puts CF's estimate statuses in the app's words", () => {
    expect(cfEstimateStatus("Pending Sent Only")).toBe("sent");
    expect(cfEstimateStatus("Pending Sent & Viewed")).toBe("sent");
    expect(cfEstimateStatus("Accepted & Schedulded")).toBe("approved");
    expect(cfEstimateStatus("Accepted")).toBe("approved");
    expect(cfEstimateStatus("Declined")).toBe("lost");
    expect(cfEstimateStatus("Closed")).toBe("lost");
    expect(cfEstimateStatus("Open")).toBe("draft");
    expect(cfEstimateStatus("")).toBe("draft");
    expect(cfEstimateStatus("Something new")).toBeNull();
  });

  it("spells a job type as the price list does when only the case differs", () => {
    const list = new Map(PRICES.map((n) => [n.toLowerCase(), n]));
    expect(priceListName("EXTERIOR WINDOW CLEANING", list)).toBe("Exterior Window Cleaning");
    expect(priceListName("POOL AREA", list)).toBe("POOL AREA");
  });

  it("knows the night's files by name, in a folder or not", () => {
    expect(cfGhlFileName("2026-11-29/cf-customers.csv")).toBe("cf-customers.csv");
    expect(cfGhlFileName("GHL-CONTACTS.JSON")).toBe("ghl-contacts.json");
    expect(cfGhlFileName("SUMMARY.txt")).toBeNull();
  });
});

describe("clients", () => {
  it("keeps CF's customer and prospect numbers apart: C424 and P424 are two people", () => {
    const p = plan();
    expect(client(p, "cf:C424").display_name).toBe("Ada Example");
    expect(client(p, "cf:P424").display_name).toBe("Dee Prospect");
    expect(client(p, "cf:C424").custom.cf_id).toBe("C424");
    expect(client(p, "cf:P424").custom.cf_id).toBe("P424");
  });

  it("makes customers active, prospects leads and archived ones archived", () => {
    const p = plan();
    expect(client(p, "cf:C424").status).toBe("active");
    expect(client(p, "cf:P430").status).toBe("lead");
    expect(client(p, "cf:C431").status).toBe("archived");
    expect(client(p, "cf:P500").status).toBe("archived");
  });

  it("takes the cell phone first, then home, and keeps the others in the notes", () => {
    const p = plan();
    const a = client(p, "cf:C424");
    expect(a.phone).toBe("+14045550101");
    expect(a.notes).toContain("Gate code on file");
    expect(a.notes).toContain("Other phones: Home 770-555-0102");
    expect(a.notes).toContain("Referred by: A neighbor");
    expect(client(p, "cf:C425").phone).toBe("+14045550103");
    expect(a.custom.cf_date_added).toBe("2023-03-14");
    expect(a.lead_source).toBe("Google");
    expect(a.property).toEqual({ line1: "10 Test Way", line2: null, city: "Milton", region: "GA", postal_code: "30004" });
  });

  it("never merges people by email alone: two customers sharing one stay two, and a GHL contact with only that email is a lead of its own", () => {
    const p = plan();
    expect(client(p, "cf:C425").email).toBe("shared@example.com");
    expect(client(p, "cf:C426").email).toBe("shared@example.com");
    expect(client(p, "cf:C425").custom.ghl_contact_id).toBeNull();
    expect(client(p, "ghl:ghlShared").status).toBe("lead");
  });

  it("puts each GHL contact on its CF record by GHL's CF ID, then phone; GHL's workflow tags stay behind", () => {
    const p = plan();
    expect(client(p, "cf:C424").custom.ghl_contact_id).toBe("ghlAda");
    expect(client(p, "cf:C424").tags).toEqual(["brand-washing", "job-scheduled"]);
    expect(client(p, "cf:P424").custom.ghl_contact_id).toBe("ghlDee");
    expect(client(p, "cf:P430").custom.ghl_contact_id).toBe("ghlEve");
    expect(p.clients.some((c) => c.source_id === "ghl:ghlAda" || c.source_id === "ghl:ghlDee")).toBe(false);
  });

  it("comes in opted out of texts when the person texted STOP or is on Do Not Disturb", () => {
    const p = plan();
    expect(client(p, "cf:P424").sms_opt_out).toBe(true);
    expect(client(p, "cf:P430").sms_opt_out).toBe(true);
    expect(client(p, "cf:C424").sms_opt_out).toBe(false);
    expect(client(p, "cf:P424").tags).toEqual([]);
  });

  it("comes in opted out of marketing email when the person unsubscribed by tag, or is on Do Not Disturb for everything or for email", () => {
    const f = files();
    const mine = JSON.parse(f["ghl-contacts.json"]!) as Array<Record<string, unknown>>;
    mine.push(
      { id: "ghlMailOff", firstName: "Mo", lastName: "Mailoff", phone: "+14045550110", dnd: false, dndSettings: { Email: { status: "active" } }, tags: [] },
      { id: "ghlAllOff", firstName: "Al", lastName: "Alloff", phone: "+14045550111", dnd: true, dndSettings: {}, tags: [] },
      { id: "ghlTagOff", firstName: "Ty", lastName: "Tagoff", phone: "+14045550112", dnd: false, dndSettings: {}, tags: ["Unsubscribed"] },
    );
    f["ghl-contacts.json"] = JSON.stringify(mine);
    const p = plan([], f);
    // Dee's tag says she unsubscribed from texts: email stays on. A plain "Unsubscribed" is both.
    expect(client(p, "cf:P424")).toMatchObject({ sms_opt_out: true, email_opt_out: false });
    expect(client(p, "ghl:ghlTagOff")).toMatchObject({ sms_opt_out: true, email_opt_out: true });
    // Eve: Do Not Disturb for texts only, so email stays on.
    expect(client(p, "cf:P430")).toMatchObject({ sms_opt_out: true, email_opt_out: false });
    expect(client(p, "ghl:ghlMailOff").email_opt_out).toBe(true);
    expect(client(p, "ghl:ghlAllOff")).toMatchObject({ sms_opt_out: true, email_opt_out: true });
    expect(client(p, "cf:C424").email_opt_out).toBe(false);
  });

  it("makes a GHL contact who isn't in CF a lead, and leaves out tests and those marked delete-me", () => {
    const p = plan();
    const fay = client(p, "ghl:ghlFay");
    expect(fay).toMatchObject({ display_name: "Fay Newlead", status: "lead", phone: "+14045550108", lead_source: "Facebook", tags: ["new fb lead"] });
    expect(fay.custom).toEqual({ cf_id: null, ghl_contact_id: "ghlFay", cf_date_added: null });
    expect(fay.property?.line1).toBe("50 Lead Ln");
    expect(p.clients.some((c) => c.source_id === "ghl:ghlTest" || c.source_id === "ghl:ghlGone")).toBe(false);
    expect(p.left_out.skipped_contacts).toBe(2);
  });
});

describe("matching clients already in the app", () => {
  const existing = (id: string, phone: string | null, email: string | null, custom: Record<string, unknown> = {}): CfGhlExistingClient => ({ id, phone, email, custom_fields: custom });

  it("by source ID, then CF ID, then GHL ID, then a phone only one has", () => {
    const p = plan([
      existing("app-ada", null, null, { source_id: "cf:C424" }),
      existing("app-ben", null, null, { cf_id: "c425" }),
      existing("app-fay", null, null, { ghl_contact_id: "ghlFay" }),
      existing("app-dee", "(404) 555-0105", null),
    ]);
    expect(client(p, "cf:C424")).toMatchObject({ id: "app-ada", matched_by: "source", owned: true });
    expect(client(p, "cf:C425")).toMatchObject({ id: "app-ben", matched_by: "cf_id", owned: false });
    expect(client(p, "ghl:ghlFay")).toMatchObject({ id: "app-fay", matched_by: "ghl_id" });
    expect(client(p, "cf:P424")).toMatchObject({ id: "app-dee", matched_by: "phone", owned: false });
  });

  it("finds a GHL lead brought in before under its new CF record, through its GHL ID", () => {
    const p = plan([existing("app-dee", "+14045550105", null, { source_id: "ghl:ghlDee", ghl_contact_id: "ghlDee" })]);
    expect(client(p, "cf:P424")).toMatchObject({ id: "app-dee", matched_by: "ghl_id", owned: true });
  });

  it("not by a phone two clients have, nor by an email when the incoming one has a phone or the email isn't one person's", () => {
    const p = plan([
      existing("app-1", "404-555-0103", null),
      existing("app-2", "404-555-0103", null),
      existing("app-3", null, "ada@example.com"),
      existing("app-4", null, "shared@example.com"),
    ]);
    expect(client(p, "cf:C425").id).toBeNull();
    expect(client(p, "cf:C424").id).toBeNull();
    expect(client(p, "ghl:ghlShared").id).toBeNull();
  });

  it("by an email only one client has, for someone with no phone", () => {
    const f = files();
    f["ghl-contacts.json"] = JSON.stringify([{ id: "ghlMo", contactName: "Mo Mail", phone: null, email: "mo@example.com", tags: [], dnd: false, dndSettings: {}, customFields: [] }]);
    const p = plan([existing("app-mo", null, "MO@example.com")], f);
    expect(client(p, "ghl:ghlMo")).toMatchObject({ id: "app-mo", matched_by: "email" });
  });

  it("matches each client in the app once", () => {
    const p = plan([existing("app-x", "+14045550101", null, { cf_id: "C424" })]);
    expect(p.clients.filter((c) => c.id === "app-x")).toHaveLength(1);
  });
});

describe("history", () => {
  it("groups a customer's estimate lines of one day into a quote, from the 37-cell rows", () => {
    const p = plan();
    const q = p.quotes.find((x) => x.source_id === "cf:est:C424:2025-05-01")!;
    expect(q).toMatchObject({ client_source_id: "cf:C424", status: "approved", cf_status: "Accepted & Schedulded", created_on: "2025-05-01" });
    expect(q.lines).toEqual([
      { name: "House Washing", description: null, quantity: 1, unit_price: 450 },
      { name: "Window Cleaning dfdfd", description: null, quantity: 1, unit_price: 180 },
      { name: "Wreath", description: null, quantity: 1, unit_price: 95 },
    ]);
    // A wreath is lighting work.
    expect(q.brand).toBe("lights");
    expect(p.quotes.find((x) => x.source_id === "cf:est:C424:2026-11-02")).toMatchObject({ status: "sent", brand: "washing", title: "Roof Cleaning" });
    expect(p.quotes.find((x) => x.source_id === "cf:est:C426:2024-08-08")?.status).toBe("lost");
    expect(p.quotes.find((x) => x.source_id === "cf:est:C431:2024-04-04")?.status).toBe("draft");
    expect(p.quotes.find((x) => x.source_id === "cf:est:P500:2023-01-02")?.status).toBe("lost");
  });

  it("reads prospects' estimates from Estimate Information and Status", () => {
    const p = plan();
    const q = p.quotes.find((x) => x.source_id === "cf:est:P424:2026-09-22")!;
    expect(q.status).toBe("sent");
    expect(q.lines.map((l) => [l.name, l.unit_price])).toEqual([["House Washing", 700], ["Driveway Cleaning", 0]]);
    expect(p.quotes.some((x) => x.client_source_id === "cf:P430")).toBe(false);
  });

  it("makes a customer's services of one past day one completed job, spelled as the price list, with the invoice number", () => {
    const p = plan();
    const job = p.jobs.find((j) => j.source_id === "cf:job:C424:2025-06-03")!;
    expect(job).toMatchObject({ client_source_id: "cf:C424", done_on: "2025-06-03", invoice_numbers: ["1201"], brand: "washing", title: "House Washing, Exterior Window Cleaning" });
    expect(job.lines).toEqual([
      { name: "House Washing", description: "Soft wash, all sides", quantity: 1, unit_price: 450 },
      { name: "Exterior Window Cleaning", description: null, quantity: 1, unit_price: 180 },
    ]);
    expect(p.jobs.map((j) => j.source_id).sort()).toEqual(["cf:job:C424:2025-06-03", "cf:job:C424:2026-05-20", "cf:job:C425:2024-07-04"]);
  });

  it("counts on-hold jobs (no date) and leaves them out", () => {
    const p = plan();
    expect(p.left_out.on_hold_job_rows).toBe(1);
    expect(p.jobs.some((j) => j.source_id.includes("2069") || j.source_id.includes("1969"))).toBe(false);
  });
});

describe("upcoming CF jobs", () => {
  const withUpcoming = () => {
    const f = files();
    f["cf-customers-jobs-estimates.csv"] = csv(HISTORY, [
      jobRow(ada, "05/22/27", "Exterior Window Cleaning", "250.00", null),
      jobRow(ada, "05/22/27", "house washing", "400.00", null, "Front and back"),
      jobRow(ada, "06/10/27", "Roof Cleaning", "", null),
      jobRow(ben, "12/05/26", "Deck Cleaning", "300.00", null),
      // Today is done work, as before.
      jobRow(ben, "11/30/26", "Driveway Cleaning", "200.00", "1300"),
    ]);
    return f;
  };

  it("makes a customer's services on one day after today one upcoming job, with its lines", () => {
    const p = plan([], withUpcoming());
    expect(p.has_cf_jobs).toBe(true);
    expect(p.upcoming_jobs.map((j) => j.source_id).sort()).toEqual(["cf:upjob:C424:2027-05-22", "cf:upjob:C424:2027-06-10", "cf:upjob:C425:2026-12-05"]);
    const ada22 = p.upcoming_jobs.find((j) => j.source_id === "cf:upjob:C424:2027-05-22")!;
    expect(ada22).toMatchObject({ client_source_id: "cf:C424", scheduled_on: "2027-05-22", brand: "washing", title: "Exterior Window Cleaning, House Washing" });
    expect(ada22.moved_from).toBeUndefined();
    expect(ada22.lines).toEqual([
      { name: "Exterior Window Cleaning", description: null, quantity: 1, unit_price: 250 },
      { name: "House Washing", description: "Front and back", quantity: 1, unit_price: 400 },
    ]);
    // No price: $0, and said.
    expect(p.problems).toContain("C424: an upcoming job on 2027-06-10 has no price, so it came in at $0");
    // Today's is done work, not upcoming.
    expect(p.jobs.map((j) => j.source_id)).toEqual(["cf:job:C425:2026-11-30"]);
  });

  it("follows a job CF moved to another day, and leaves one that's still there", () => {
    const p = planCfGhlImport(withUpcoming(), {
      today: "2026-11-30", priceList: PRICES,
      // Here already: Ada's on May 22 (still there) and on May 30 (CF moved it to June 10); Ben's on Dec 1 (moved to Dec 5).
      upcoming: ["cf:upjob:C424:2027-05-22", "cf:upjob:C424:2027-05-30", "cf:upjob:C425:2026-12-01"],
    });
    const by = (id: string) => p.upcoming_jobs.find((j) => j.source_id === id)!;
    expect(by("cf:upjob:C424:2027-05-22").moved_from).toBeUndefined();
    expect(by("cf:upjob:C424:2027-06-10").moved_from).toBe("cf:upjob:C424:2027-05-30");
    expect(by("cf:upjob:C425:2026-12-05").moved_from).toBe("cf:upjob:C425:2026-12-01");
    expect(summarizeCfGhlPlan(p, new Set(["cf:upjob:C424:2027-05-22"])).upcoming_jobs).toEqual({ new: 0, updated: 1, moved: 2 });
  });

  it("lets tonight's finished job take over an upcoming one whose day passed, rather than moving it", () => {
    const f = withUpcoming();
    // Ben's Nov 30 job was upcoming last night; tonight it's done (today), and he has another on Dec 5.
    const p = planCfGhlImport(f, { today: "2026-11-30", priceList: PRICES, upcoming: ["cf:upjob:C425:2026-11-30"] });
    expect(p.upcoming_jobs.find((j) => j.source_id === "cf:upjob:C425:2026-12-05")!.moved_from).toBeUndefined();
    expect(p.jobs.map((j) => j.source_id)).toContain("cf:job:C425:2026-11-30");
  });

  it("says when CF's jobs file didn't come, so nothing is called off", () => {
    const f = files();
    delete f["cf-customers-jobs-estimates.csv"];
    expect(planCfGhlImport(f, { today: "2026-11-30" }).has_cf_jobs).toBe(false);
  });

  it("calls nothing off when CF's jobs file came but isn't one (only headers, other columns, a login page)", () => {
    expect(planCfGhlImport(files(), { today: "2026-11-30" }).has_cf_jobs).toBe(true);
    const header = files()["cf-customers-jobs-estimates.csv"]!.split(/\r?\n/)[0]!;
    for (const text of [header + "\n", header.replace("Job Date", "Service Day") + "\n" + files()["cf-customers-jobs-estimates.csv"]!.split(/\r?\n/).slice(1).join("\n"), "<!DOCTYPE html><html><body>Please log in</body></html>"]) {
      const plan = planCfGhlImport({ ...files(), "cf-customers-jobs-estimates.csv": text }, { today: "2026-11-30" });
      expect(plan.has_cf_jobs).toBe(false);
    }
  });
});

describe("GHL deals", () => {
  it("makes an open lead with no quote a request in its stage and brand", () => {
    const p = plan();
    expect(p.requests.find((r) => r.source_id === "ghl:opp:oFayLead")).toEqual({
      source_id: "ghl:opp:oFayLead", client_source_id: "ghl:ghlFay", title: "Washing lead", brand: "washing", stage: "inbound",
      details: "From GoHighLevel: Inbound Lead, from Facebook Ad, worth $450.00.", created_on: "2026-11-20",
    });
  });

  it("names a stage from the deals' CSV when its id isn't a known one", () => {
    const p = plan();
    expect(p.requests.find((r) => r.source_id === "ghl:opp:oEveHot")).toMatchObject({ client_source_id: "cf:P430", brand: "lights", stage: "hot", title: "Christmas lights lead" });
    const f = files();
    delete f["ghl-opportunities.csv"];
    const without = plan([], f);
    expect(without.requests.some((r) => r.source_id === "ghl:opp:oEveHot")).toBe(false);
    expect(without.problems.some((x) => x.includes("oEveHot"))).toBe(true);
  });

  it("makes every deal of a known pipeline a quote of its own: won approved, lost or abandoned lost, open in Quote Sent sent", () => {
    const p = plan();
    expect(p.quotes.find((q) => q.source_id === "ghl:deal:oDeeQuote")).toEqual({
      source_id: "ghl:deal:oDeeQuote", client_source_id: "cf:P424", title: "Washing deal", status: "sent", cf_status: null, brand: "washing",
      created_on: "2026-09-22", pipeline_stage: "quote_sent", lines: [{ name: "GoHighLevel deal", description: null, quantity: 1, unit_price: 700 }],
    });
    expect(p.quotes.find((q) => q.source_id === "ghl:deal:oAdaWon")).toMatchObject({ client_source_id: "cf:C424", status: "approved", created_on: "2025-06-01", pipeline_stage: null });
    // A deal in Quote Sent is a quote, not a lead.
    expect(p.requests.some((r) => r.source_id === "ghl:opp:oDeeQuote")).toBe(false);
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([
      { id: "oLost", contactId: "ghlFay", pipelineId: WASH, pipelineStageId: "72affd88-104a-4253-9353-ef7a6a05d4bd", status: "lost", monetaryValue: 300, createdAt: "2026-07-01T15:00:00.000Z", name: "  Fay   Newlead " },
      { id: "oGone", contactId: "ghlFay", pipelineId: LIGHTS, pipelineStageId: "6f5025cd-1ac7-41e9-bc46-b55e6e36b3a1", status: "abandoned", monetaryValue: 900, createdAt: "2026-07-02T15:00:00.000Z" },
    ]);
    const q = plan([], f).quotes;
    expect(q.find((x) => x.source_id === "ghl:deal:oLost")).toMatchObject({ status: "lost", title: "Fay Newlead", brand: "washing" });
    expect(q.find((x) => x.source_id === "ghl:deal:oGone")).toMatchObject({ status: "lost", title: "Christmas lights deal", brand: "lights" });
  });

  it("dates a deal by the day GHL made it, in the business's time zone", () => {
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([
      // 12:30 am UTC on June 1 is still May 31 in Georgia; 4:30 am UTC is June 1 there.
      { id: "oMay", contactId: "ghlFay", pipelineId: WASH, status: "won", monetaryValue: 100, createdAt: "2026-06-01T00:30:00.000Z" },
      { id: "oJune", contactId: "ghlFay", pipelineId: WASH, status: "won", monetaryValue: 200, createdAt: "2026-06-01T04:30:00.000Z" },
      // A lead made just after midnight UTC, too.
      { id: "oLead", contactId: "ghlFay", pipelineId: WASH, pipelineStageId: "83ffaae9-d5c3-4177-8e14-ea6d68530610", status: "open", createdAt: "2026-11-21T02:00:00.000Z" },
    ]);
    const p = plan([], f);
    expect(p.quotes.find((q) => q.source_id === "ghl:deal:oMay")?.created_on).toBe("2026-05-31");
    expect(p.quotes.find((q) => q.source_id === "ghl:deal:oJune")?.created_on).toBe("2026-06-01");
    expect(p.requests.find((r) => r.source_id === "ghl:opp:oLead")?.created_on).toBe("2026-11-20");
    // In another business's time zone, the same instant is another day.
    const utc = planCfGhlImport(f, { today: "2026-11-30", timeZone: "UTC" });
    expect(utc.quotes.find((q) => q.source_id === "ghl:deal:oMay")?.created_on).toBe("2026-06-01");
  });

  it("brings a deal with no value in at $0, saying nothing about it", () => {
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([{ id: "oNone", contactId: "ghlFay", pipelineId: WASH, status: "won", monetaryValue: null, createdAt: "2026-08-01T15:00:00.000Z" }]);
    const p = plan([], f);
    expect(p.quotes.find((q) => q.source_id === "ghl:deal:oNone")?.lines).toEqual([{ name: "GoHighLevel deal", description: null, quantity: 1, unit_price: 0 }]);
    expect(p.problems.some((x) => x.includes("oNone"))).toBe(false);
  });

  it("leaves out a deal in a pipeline it doesn't know, or whose person isn't brought in", () => {
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([
      { id: "oOther", contactId: "ghlFay", pipelineId: "someOtherPipeline", status: "won", monetaryValue: 50, createdAt: "2026-08-01T15:00:00.000Z" },
      { id: "oNobody", contactId: "ghlNobody", pipelineId: WASH, status: "won", monetaryValue: 50, createdAt: "2026-08-01T15:00:00.000Z" },
      { id: "oTestWon", contactId: "ghlTest", pipelineId: WASH, status: "won", monetaryValue: 50, createdAt: "2026-08-01T15:00:00.000Z" },
      { id: "oNoContact", pipelineId: WASH, status: "won", monetaryValue: 50, createdAt: "2026-08-01T15:00:00.000Z" },
    ]);
    const p = plan([], f);
    expect(p.quotes.some((q) => q.source_id.startsWith("ghl:deal:"))).toBe(false);
    expect(p.left_out.deals_without_a_client).toBe(3);
    expect(p.problems.filter((x) => x.includes("oOther"))).toEqual(["GHL deal oOther is in a pipeline this doesn't know, so it was left out"]);
  });

  it("leaves a deal open in a stage past Quote Sent out, and counts it", () => {
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([{ id: "oDone", contactId: "ghlFay", pipelineId: LIGHTS, pipelineStageId: "5397a4f7-1e15-4586-bc3b-bfb2a96357a4", status: "open", monetaryValue: 80, createdAt: "2026-08-01T15:00:00.000Z" }]);
    const p = plan([], f);
    expect(p.quotes.some((q) => q.source_id === "ghl:deal:oDone")).toBe(false);
    expect(p.requests).toEqual([]);
    expect(p.left_out.open_deals_past_quote_sent).toBe(1);
  });

  it("no longer marks a CF estimate as in Quote Sent: the deal stands for itself", () => {
    const p = plan();
    expect(p.quotes.find((q) => q.source_id === "cf:est:P424:2026-09-22")?.pipeline_stage).toBeNull();
    expect(p.quotes.filter((q) => q.source_id.startsWith("cf:est:")).every((q) => q.pipeline_stage === null)).toBe(true);
    expect(p.problems.some((x) => x.includes("has no open estimate"))).toBe(false);
  });

  it("leaves skipped contacts' deals out, counted", () => {
    const p = plan();
    expect(p.left_out.deals_without_a_client).toBe(1);
    expect(p.requests.some((r) => r.source_id === "ghl:opp:oTest") || p.quotes.some((q) => q.source_id === "ghl:deal:oTest")).toBe(false);
    expect(p.has_deals).toBe(true);
  });

  it("makes a lead a request even when the person already has an open quote in that brand", () => {
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([{ id: "oAdaLead", contactId: "ghlAda", pipelineId: WASH, pipelineStageId: "83ffaae9-d5c3-4177-8e14-ea6d68530610", status: "open", createdAt: "2026-11-25T15:00:00.000Z" }]);
    const p = plan([], f);
    // Ada has CF's pending Roof Cleaning estimate from Nov 2; her new lead still shows as a lead.
    expect(p.quotes.some((q) => q.source_id === "cf:est:C424:2026-11-02" && q.status === "sent")).toBe(true);
    expect(p.requests).toEqual([expect.objectContaining({ source_id: "ghl:opp:oAdaLead", client_source_id: "cf:C424", stage: "inbound", created_on: "2026-11-25" })]);
  });

  it("closes no lead when the deals came without the contacts: none of them would have a person", () => {
    const f = files();
    delete f["ghl-contacts.json"];
    const p = plan([], f);
    expect(p.requests).toEqual([]);
    expect(p.has_deals).toBe(false);
    f["ghl-contacts.json"] = "[]";
    expect(plan([], f).has_deals).toBe(false);
  });
});

describe("a night's files", () => {
  it("needs CF's customers, their history and prospects, and GHL's contacts, each with something in it", () => {
    expect(missingCfGhlFiles(files())).toEqual([]);
    const f = files();
    delete f["cf-prospects.csv"];
    f["ghl-contacts.json"] = " \n";
    delete f["ghl-opportunities.json"];
    expect(missingCfGhlFiles(f)).toEqual(["cf-prospects.csv", "ghl-contacts.json"]);
  });

  it("says when a CF record brought in before isn't in CF's files any more, and leaves it be", () => {
    const p = plan([
      { id: "app-gone", phone: null, email: null, custom_fields: { source_id: "cf:P777", cf_id: "P777" } },
      { id: "app-ada", phone: null, email: null, custom_fields: { source_id: "cf:C424", cf_id: "C424" } },
    ]);
    expect(p.problems.filter((x) => x.includes("isn't in Customer Factor's files any more"))).toEqual([
      "P777 isn't in Customer Factor's files any more (merged, deleted, or now a customer under another ID?); it was left as it is",
    ]);
    expect(p.clients.some((c) => c.id === "app-gone")).toBe(false);
    // Without the prospects file, a prospect can't be told missing.
    const f = files();
    delete f["cf-prospects.csv"];
    expect(plan([{ id: "app-dee", phone: null, email: null, custom_fields: { source_id: "cf:P424" } }], f).problems.join()).not.toContain("any more");
  });
});

describe("summary", () => {
  it("counts what's new, kept up to date and only linked", () => {
    const p = plan([{ id: "app-ada", phone: null, email: null, custom_fields: { source_id: "cf:C424" } }, { id: "app-ben", phone: "404-555-0103", email: null, custom_fields: {} }]);
    const s = summarizeCfGhlPlan(p, new Set(["cf:est:C424:2025-05-01", "cf:job:C424:2025-06-03"]));
    expect(s.clients).toEqual({ new: p.clients.length - 2, updated: 1, linked: 1 });
    const fromCf = p.quotes.filter((q) => q.source_id.startsWith("cf:est:")).length;
    expect(s.quotes).toEqual({ new: fromCf - 1, updated: 1 });
    expect(s.deals).toEqual({ new: p.quotes.length - fromCf, updated: 0 });
    expect(s.jobs).toEqual({ new: 2, updated: 1 });
    expect(s.requests.new).toBe(p.requests.length);
  });

  it("adds up GHL's won deals since June 1 per brand, from the deals alone", () => {
    const f = files();
    f["ghl-opportunities.json"] = JSON.stringify([
      { id: "w1", contactId: "ghlFay", pipelineId: WASH, status: "won", monetaryValue: 1000.1, createdAt: "2026-06-01T04:30:00.000Z" },
      { id: "w2", contactId: "ghlAda", pipelineId: WASH, status: "won", monetaryValue: 250.25, createdAt: "2026-11-01T15:00:00.000Z" },
      { id: "w3", contactId: "ghlDee", pipelineId: WASH, status: "won", monetaryValue: null, createdAt: "2026-09-01T15:00:00.000Z" },
      // Before June 1 in Georgia (May 31, 11:30 pm), lost, or open: not counted.
      { id: "w4", contactId: "ghlFay", pipelineId: WASH, status: "won", monetaryValue: 999, createdAt: "2026-06-01T03:30:00.000Z" },
      { id: "w5", contactId: "ghlFay", pipelineId: WASH, status: "lost", monetaryValue: 999, createdAt: "2026-07-01T15:00:00.000Z" },
      { id: "w6", contactId: "ghlFay", pipelineId: WASH, pipelineStageId: "7d96d794-d78d-4c40-83f7-2482ed2d3442", status: "open", monetaryValue: 999, createdAt: "2026-07-01T15:00:00.000Z" },
      { id: "l1", contactId: "ghlEve", pipelineId: LIGHTS, status: "won", monetaryValue: 1500, createdAt: "2026-10-15T15:00:00.000Z" },
      { id: "l2", contactId: "ghlFay", pipelineId: LIGHTS, status: "won", monetaryValue: 87.5, createdAt: "2026-11-02T15:00:00.000Z" },
    ]);
    const p = plan([], f);
    // Ada's CF estimates (one approved, one still out) aren't in it: only the deals are.
    expect(summarizeCfGhlPlan(p).won_since_tracking).toEqual({ washing: { deals: 3, value: 1250.35 }, lights: { deals: 2, value: 1587.5 } });
  });

  it("is the same plan from the same files", () => {
    expect(plan()).toEqual(plan());
  });
});

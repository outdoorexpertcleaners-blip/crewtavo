/**
 * The setup file (routes/setupFile.ts, services/setupFile.ts): the test site's setup downloaded and
 * brought in on an empty site reproduces it, a second time changes nothing, sequences and rules
 * arrive turned off, secrets, Settings → Sending, the team and customers never travel, only owners
 * and admins use it, and a file that isn't right is turned away in plain words. Everything here is
 * invented: the businesses, their numbers (555-01xx) and their emails (example.com).
 */
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { SETUP_SETTINGS_NEVER, setupUnchanged, type SetupReport } from "@crewtavo/core/setupFile";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { DAMAGED_PICTURE, MISSING_PICTURE, NEWER_SETUP_FILE, NOT_A_SETUP_FILE, type SetupFile } from "../src/services/setupFile";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const current = vi.hoisted(() => ({ world: null as unknown as MemoryDb, user: "" }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient: client } = await import("./fixtures/memoryDb");
  const db = () => client(() => current.world, () => ({ sub: current.user }));
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: db, userClient: db };
});
// Bringing a setup in sends nothing: any email or text tried here fails the test.
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  sendEmail: async () => {
    throw new Error("A setup file sent an email");
  },
  sendSms: async () => {
    throw new Error("A setup file sent a text");
  },
}));
const { app } = await import("../src/app");

const env: Env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://app.example.com" };

const TEST = "00000000-0000-4000-8000-0000000000a1";
const LIVE = "00000000-0000-4000-8000-0000000000b1";
const OWNER = "00000000-0000-4000-8000-0000000000c1";
const OFFICE = "00000000-0000-4000-8000-0000000000c2";
const STRANGER = "00000000-0000-4000-8000-0000000000c3";
const ids = { house: "00000000-0000-4000-8000-0000000000d1", roof: "00000000-0000-4000-8000-0000000000d2", lights: "00000000-0000-4000-8000-0000000000d3" };
const SECTION = "00000000-0000-4000-8000-0000000000e1";
const STYLE = "00000000-0000-4000-8000-0000000000e2";
const TEMPLATE = "00000000-0000-4000-8000-0000000000e3";
const OPTION = "00000000-0000-4000-8000-0000000000e4";
const CHECKLIST = "00000000-0000-4000-8000-0000000000e5";
const SECRET = "sk_live_made_up_for_this_test_000";

/** A tiny picture of one color, so each is different (and so its own SHA-256). */
function png(shade: number): Uint8Array {
  const p = new PNG({ width: 4, height: 3 });
  p.data.fill(shade);
  return new Uint8Array(PNG.sync.write(p));
}
function jpg(shade: number): Uint8Array {
  return new Uint8Array(jpeg.encode({ data: Buffer.alloc(8 * 6 * 4, shade), width: 8, height: 6 }, 90).data);
}
const pic = (company: string, folder: string, n: number, ext: "png" | "jpg") => `${company}/${folder}/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.${ext}`;

/** The test site, set up the way the owner set it up, with customers, secrets and a team that must stay behind. */
function testSite(world: MemoryDb) {
  const files = world.files;
  files[pic(TEST, "logo", 1, "png")] = png(10);
  files[pic(TEST, "proposal", 2, "png")] = png(20);
  files[pic(TEST, "proposal", 3, "jpg")] = jpg(30);
  files[pic(TEST, "proposal", 4, "jpg")] = jpg(40);
  files[pic(TEST, "services", 5, "jpg")] = jpg(50);
  files[pic(TEST, "letterhead", 6, "png")] = png(60);
  const t = world.tables;
  t.companies!.push({
    id: TEST,
    name: "Test Site Cleaners",
    phone: "(470) 555-0100",
    email: "office@example.com",
    website: "https://cleaners.example.com",
    address: { line1: "1 Test Way", city: "Exampleville", region: "GA", postal_code: "30000" },
    timezone: "America/New_York",
    currency: "USD",
    trade_preset: "general",
    settings: {
      payment_terms_days: 15,
      quote_valid_days: 45,
      working_hours: { start: "08:00", end: "17:00", days: [1, 2, 3, 4, 5] },
      arrival_window_min: 120,
      branding: { color: "#000080", logo: pic(TEST, "logo", 1, "png"), logo_size: [4, 3] },
      clock: { breaks: "unpaid", mode: "brand" },
      review_url: "https://g.example.com/washing",
      review_url_lights: "https://g.example.com/lights",
      sequence_alert_phone: "+14705550101",
      weather_rules: [{ id: "w1", service_id: ids.house, max_wind_mph: 20 }],
      big_proposal: {
        enabled: true,
        brands: {
          washing: { name: "Test Washing LLC", owner: "Pat Example", address: ["1 Test Way"], phone: "(470) 555-0102", email: "washing@example.com", color: "#000080", logo: pic(TEST, "proposal", 2, "png"), intro_html: "<p>Hi {first_name}</p>", closing_html: "<p>Thanks</p>", agreement_html: "", testimonials_html: "", testimonials_picture: null, insurance_picture: pic(TEST, "proposal", 3, "jpg"), photos: [pic(TEST, "proposal", 4, "jpg"), pic(TEST, "proposal", 3, "jpg")], photos_title: "Before & After Photos", photos_caption: "", terms_url: "", show_expiry: false },
          lights: { name: "Test Lights LLC", owner: "Pat Example", address: [], phone: "(470) 555-0103", email: "lights@example.com", color: "#ff0000", logo: null, intro_html: "<p>Hello</p>", closing_html: "<p>Bye</p>", agreement_html: "", testimonials_html: "", testimonials_picture: null, insurance_picture: null, photos: [], photos_title: "Our projects", photos_caption: "", terms_url: "", show_expiry: true },
        },
      },
      // Never travel:
      sending: { washing: "live", lights: "live", test_emails: ["tester@example.com"], test_phones: ["+14705550104"] },
      autopay: { enabled: true },
      maps: { google_key: SECRET },
      ai: { service: "openai", key: SECRET },
      terms: { version: 3 },
    },
  });
  t.services!.push(
    { id: ids.house, company_id: TEST, name: "House Washing", description: "Soft wash, all sides.", category: "Washing", unit: "ea", unit_price: 450, unit_cost: 60, labor_cost: null, taxable: false, formula: null, formula_target: "quantity", active: true, sort: 1, add_to_every_job: false, default_depth_in: null, picture: pic(TEST, "services", 5, "jpg"), picture_width: 8, picture_height: 6 },
    { id: ids.roof, company_id: TEST, name: "Roof Cleaning", description: null, category: "Washing", unit: "sq ft", unit_price: 0.35, unit_cost: null, labor_cost: null, taxable: false, formula: null, formula_target: "quantity", active: true, sort: 2, add_to_every_job: false, default_depth_in: null, picture: null },
    { id: ids.lights, company_id: TEST, name: "Basic Roofline Package", description: "C9 bulbs.", category: "Lights", unit: "ft", unit_price: 8, unit_cost: 2, labor_cost: 1, taxable: true, formula: null, formula_target: "quantity", active: true, sort: 3, add_to_every_job: false, default_depth_in: null, picture: null },
  );
  t.service_materials!.push({ id: "m1", company_id: TEST, service_id: ids.lights, supplier: "Example Supply", item_number: "C9-100", name: "C9 bulbs", uom: "box", uom_name: "Box", per_unit: 0.1, length_ft: null, unit_price: 40, price_note: null, sort: 0 });
  t.custom_field_definitions!.push({ id: "cf1", company_id: TEST, record_type: "client", key: "gate_code", label: "Gate code", type: "text", choices: [], show_on_pdf: false, show_in_portal: false, sort: 0, archived_at: null });
  t.contract_sections!.push({ id: SECTION, company_id: TEST, title: "Cancellation", body: "<p>Cancel within 3 days.</p>", place: "terms", initials: true, sort: 0 });
  t.document_templates!.push({ id: STYLE, company_id: TEST, name: "Washing estimate", is_default: true, settings: { letterhead: "custom", letterhead_header: { path: pic(TEST, "letterhead", 6, "png"), width: 4, height: 3 }, header: "banner", color: "#000080", sections: [SECTION], terms: "Pay when done." } });
  t.quotes!.push(
    { id: TEMPLATE, company_id: TEST, is_template: true, status: "draft", client_id: null, title: "House wash + driveway", message: "Thanks for asking.", discount_amount: 0, tax_rate: 0, deposit_amount: 0, deposit_percent: 25, brand: "washing", work_kind: null, recurrence_rule: null, active_months: null, payment_schedule: null, custom_fields: {}, section_ids: [SECTION], template_id: STYLE, option_id: OPTION },
    // A customer's quote: a record, never part of a setup.
    { id: "00000000-0000-4000-8000-0000000000f9", company_id: TEST, is_template: false, status: "sent", client_id: "client-1", number: 1042, title: "Jordan's house", message: null, discount_amount: 0, tax_rate: 0, deposit_amount: 0 },
  );
  t.quote_options!.push({ id: OPTION, company_id: TEST, quote_id: TEMPLATE, name: "Good", tier: "good", style: "cards", highlights: ["Soft wash"], warranty: "", section_ids: [], sort: 0 });
  t.quote_line_items!.push(
    { company_id: TEST, quote_id: TEMPLATE, name: "House Washing", description: "Soft wash, all sides.", quantity: 1, unit: "ea", unit_price: 450, unit_cost: 60, unit_labor_cost: null, material_cost: null, materials: null, parts: null, formula: null, taxable: false, optional: false, selected: true, option_group: null, option_id: OPTION, service_id: ids.house, sort: 0 },
    { company_id: TEST, quote_id: TEMPLATE, name: "Driveway", description: null, quantity: 1, unit: "ea", unit_price: 150, unit_cost: null, unit_labor_cost: null, material_cost: null, materials: null, parts: null, formula: null, taxable: false, optional: true, selected: false, option_group: null, option_id: null, service_id: null, sort: 1 },
  );
  t.checklist_templates!.push({ id: CHECKLIST, company_id: TEST, name: "Before leaving", items: [{ key: "hose", label: "Hose put away", type: "check", required: true, sop_page_id: "00000000-0000-4000-8000-000000000999" }], active: true, every_job: false, show_to_client: false, work: [] });
  t.checklist_template_services!.push({ company_id: TEST, template_id: CHECKLIST, service_id: ids.house });
  t.intake_forms!.push({ id: "if1", company_id: TEST, slug: "free-estimate", name: "Free estimate", kind: "request", questions: [{ key: "stories", label: "How many stories?", type: "number", required: false }], service_ids: [ids.house, ids.roof], service_area_zips: ["30004"], slot_minutes: null, lead_time_days: 1, max_per_day: null, requires_approval: false, active: true, brand: "washing", lead_source: "Website", pick_time: false, crew_id: "crew-1" });
  t.website_forms!.push(
    { id: "wf1", company_id: TEST, key: "abcd1234ef", kind: "contact", name: "Contact us", email_to: ["office@example.com"], redirect_url: null, allowed_sites: ["cleaners.example.com"] },
    { id: "wf2", company_id: TEST, key: "zzzz9999yy", kind: "careers", name: "Jobs", email_to: [], redirect_url: null, allowed_sites: [] },
  );
  t.sequences!.push({ id: "s1", company_id: TEST, name: "PW Dialing", brand: "washing", trigger: "request.created", on_reply: "hot", send_window: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }, steps: [{ kind: "text", body: "Hi {{first_name}}, this is {{company}}." }, { kind: "wait", minutes: 60, window: null }, { kind: "end" }], template_key: "dialing_washing", enabled: true });
  t.automation_rules!.push(
    { id: "r1", company_id: TEST, name: "Tell clients their request came in", description: null, trigger: "request.created", delay_minutes: 0, conditions: [], actions: [{ type: "send_email", subject: "Got it", body: "Thanks, {{client.first_name}}." }], template_key: "request_received", enabled: true, run_count: 12, last_run_at: "2026-11-01T00:00:00Z" },
    { id: "r2", company_id: TEST, name: "New lead alert", description: null, trigger: "request.created", delay_minutes: 0, conditions: [], actions: [{ type: "notify", user_ids: [OWNER], title: "New lead" }], template_key: null, enabled: true },
  );
  // What must never leave: connections and their keys, the team, customers, numbering.
  t.integrations!.push({ company_id: TEST, provider: "stripe", settings: { secret_key: SECRET } }, { company_id: TEST, provider: "quo", settings: { api_key: SECRET } });
  t.clients!.push({ id: "client-1", company_id: TEST, name: "Jordan Sample", phone: "(470) 555-0109", email: "jordan@example.com" });
  t.number_sequences!.push({ company_id: TEST, kind: "quote", next_value: 1043 });
}

/** The live site: just made, with its own name, its sending lock, a starter rule that's on, and its numbering. */
function liveSite(world: MemoryDb) {
  world.tables.companies!.push({ id: LIVE, name: "Live Site Cleaners", phone: null, email: null, website: null, address: {}, timezone: "America/Chicago", currency: "USD", trade_preset: "general", settings: { sending: { washing: "test", lights: "test", test_emails: [], test_phones: [] } } });
  world.tables.automation_rules!.push({ id: "live-r1", company_id: LIVE, name: "Tell clients their request came in", description: null, trigger: "request.created", delay_minutes: 0, conditions: [], actions: [{ type: "send_email", subject: "We got it", body: "Hello" }], template_key: "request_received", enabled: true });
  world.tables.number_sequences!.push({ company_id: LIVE, kind: "quote", next_value: 1 });
}

const TABLES = ["companies", "services", "service_materials", "custom_field_definitions", "contract_sections", "document_templates", "quotes", "quote_options", "quote_line_items", "checklist_templates", "checklist_template_services", "intake_forms", "website_forms", "sequences", "automation_rules", "integrations", "clients", "number_sequences"];

beforeEach(() => {
  current.world = memoryDb(Object.fromEntries(TABLES.map((t) => [t, []])));
  current.world.tables.memberships = [
    { company_id: TEST, user_id: OWNER, role: "owner", role_id: null, active: true },
    { company_id: LIVE, user_id: OWNER, role: "admin", role_id: null, active: true },
    { company_id: LIVE, user_id: OFFICE, role: "office", role_id: null, active: true },
  ];
  testSite(current.world);
  liveSite(current.world);
  current.user = OWNER;
});

const call = (method: string, path: string, company: string, body?: string) =>
  app.request(`/api${path}`, { method, headers: { Authorization: "Bearer token", "X-Company-Id": company, "Content-Type": "application/json" }, body }, env);

async function download(company = TEST): Promise<SetupFile> {
  const res = await call("GET", "/setup-file", company);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toMatch(/attachment; filename=".*-setup-\d{4}-\d{2}-\d{2}\.json"/);
  return (await res.json()) as SetupFile;
}
async function bringIn(file: unknown, step: "preview" | "apply", company = LIVE): Promise<SetupReport> {
  const res = await call("POST", `/setup-file/${step}`, company, typeof file === "string" ? file : JSON.stringify(file));
  expect(res.status).toBe(200);
  return (await res.json()) as SetupReport;
}
const area = (report: SetupReport, key: string) => report.areas.find((a) => a.area === key)!;
const rowsOf = (table: string, company: string) => current.world.tables[table]!.filter((r) => r.company_id === company);
/** Everything a site holds, to see a preview writes nothing. */
const snapshot = () => JSON.stringify({ tables: current.world.tables, files: Object.keys(current.world.files).sort() });
/** The parts of a file that are the setup itself (not who made it or when). */
const setupOf = ({ format: _f, version: _v, made_at: _m, from: _from, company, ...rest }: SetupFile) => ({ ...rest, company: company && { ...company, name: undefined } });

describe("the setup file", () => {
  it("holds the setup by name, with its pictures inside, and nothing secret, sending, team or customer", async () => {
    const file = await download();
    const text = JSON.stringify(file);
    expect(file).toMatchObject({ format: "business-setup", version: 1, from: { name: "Test Site Cleaners" } });
    // No secret, no customer, no sending lock, no person.
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("Jordan");
    expect(text).not.toContain("555-0109");
    expect(text).not.toContain("tester@example.com");
    expect(text).not.toContain(OWNER);
    expect(text).not.toContain("crew-1");
    expect(text).not.toContain(TEST); // no path or id of this site's
    for (const key of Object.keys(SETUP_SETTINGS_NEVER)) expect(file.settings).not.toHaveProperty(key);
    expect(file).not.toHaveProperty("integrations");
    expect(file).not.toHaveProperty("number_sequences");
    expect(file.settings.branding).toEqual({ color: "#000080" });
    // A weather rule names its price list item; links to guides stay behind.
    expect(file.settings.weather_rules).toEqual([{ id: "w1", applies_to: "House Washing", max_wind_mph: 20 }]);
    expect(file.checklists[0]!.items[0]).not.toHaveProperty("sop_page_id");
    expect(file.checklists[0]!.services).toEqual(["House Washing"]);
    // Things point at each other by name.
    expect(file.quote_templates).toHaveLength(1);
    expect(file.quote_templates[0]).toMatchObject({ title: "House wash + driveway", sections: ["Cancellation"], document_style: "Washing estimate", shown_option: 0 });
    expect(file.quote_templates[0]!.lines.map((l) => [l.service, l.option])).toEqual([["House Washing", 0], [null, null]]);
    expect(file.document_templates[0]!.settings.sections).toEqual(["Cancellation"]);
    expect(file.booking_forms[0]).toMatchObject({ slug: "free-estimate", services: ["House Washing", "Roof Cleaning"], brand: "washing", lead_source: "Website" });
    expect(file.website_forms.map((f) => f.name)).toEqual(["Contact us"]);
    // Pictures: each once, named by its SHA-256, and used by that name.
    expect(Object.keys(file.pictures)).toHaveLength(6);
    expect(file.logo).toMatch(/^[0-9a-f]{64}$/);
    expect(file.proposal!.brands.washing.photos).toHaveLength(2);
    expect(file.proposal!.brands.washing.photos[1]).toBe(file.proposal!.brands.washing.insurance_picture);
    expect(file.services[0]!.picture).toMatch(/^[0-9a-f]{64}$/);
    // Sequences and rules carry no on-or-off, nor anything about their runs; a notice to a person goes to owners and admins.
    expect(file.sequences[0]).not.toHaveProperty("enabled");
    expect(file.automations[0]).not.toHaveProperty("enabled");
    expect(text).not.toContain("run_count");
    expect(file.automations.find((r) => r.name === "New lead alert")!.actions).toEqual([{ type: "notify", roles: ["owner", "admin"], title: "New lead" }]);
  });

  it("previews without writing anything, then brings it all in on the live site, and a second time changes nothing", async () => {
    const file = await download();
    const before = snapshot();
    const preview = await bringIn(file, "preview");
    expect(snapshot()).toBe(before);
    expect(preview.from.name).toBe("Test Site Cleaners");
    expect(area(preview, "services").added).toEqual(["House Washing", "Roof Cleaning", "Basic Roofline Package"]);
    expect(area(preview, "quote_templates").added).toEqual(["House wash + driveway"]);
    // The live site's own starter rule is on: it's matched by its template and turned off.
    expect(area(preview, "automations")).toMatchObject({ added: ["New lead alert"], changed: ["Tell clients their request came in"] });
    expect(area(preview, "company").notes).toContain("Your business name stays as it is on this site.");

    const summary = await bringIn(file, "apply");
    expect(summary.areas.flatMap((a) => a.failed)).toEqual([]);
    expect(area(summary, "services").added).toHaveLength(3);
    expect(area(summary, "proposal").added).toHaveLength(1);

    // The live site now has the same setup, under its own name, pictures and all.
    const copied = await download(LIVE);
    expect(setupOf(copied)).toEqual(setupOf(file));
    expect(copied.from.name).toBe("Live Site Cleaners");
    expect(current.world.tables.companies!.find((c) => c.id === LIVE)).toMatchObject({ name: "Live Site Cleaners", phone: "(470) 555-0100", timezone: "America/New_York" });
    // Its pictures are its own files, in its own folders.
    const live = current.world.tables.companies!.find((c) => c.id === LIVE)!.settings;
    expect(live.branding.logo).toMatch(new RegExp(`^${LIVE}/logo/`));
    expect(live.big_proposal.brands.washing.photos.every((p: string) => p.startsWith(`${LIVE}/proposal/`))).toBe(true);
    expect(rowsOf("services", LIVE).find((s) => s.name === "House Washing")!.picture).toMatch(new RegExp(`^${LIVE}/services/.*\\.jpg$`));
    // A weather rule points at the live site's own price list item.
    expect(live.weather_rules[0].service_id).toBe(rowsOf("services", LIVE).find((s) => s.name === "House Washing")!.id);
    // A quote template is still a template: no client, no number.
    expect(rowsOf("quotes", LIVE)).toHaveLength(1);
    expect(rowsOf("quotes", LIVE)[0]).toMatchObject({ is_template: true, status: "draft", client_id: null });
    expect(rowsOf("quotes", LIVE)[0]!.number).toBeUndefined();
    // A new website form has its own address here.
    expect(rowsOf("website_forms", LIVE)[0]!.key).not.toBe("abcd1234ef");
    expect(rowsOf("intake_forms", LIVE)[0]!.crew_id).toBeUndefined();

    // What never travels is as it was.
    expect(live.sending).toEqual({ washing: "test", lights: "test", test_emails: [], test_phones: [] });
    for (const key of ["autopay", "maps", "ai", "terms"]) expect(live).not.toHaveProperty(key);
    expect(rowsOf("integrations", LIVE)).toEqual([]);
    expect(rowsOf("clients", LIVE)).toEqual([]);
    expect(rowsOf("number_sequences", LIVE)).toEqual([{ company_id: LIVE, kind: "quote", next_value: 1 }]);
    expect(current.world.tables.memberships!.filter((m) => m.company_id === LIVE)).toHaveLength(2);

    // Sequences and rules arrive turned off, and the one that was on here is off now.
    expect(rowsOf("sequences", LIVE).map((s) => s.enabled)).toEqual([false]);
    expect(rowsOf("automation_rules", LIVE).map((r) => [r.name, r.enabled])).toEqual([["Tell clients their request came in", false], ["New lead alert", false]]);
    expect(rowsOf("automation_rules", LIVE)[0]!.actions).toEqual([{ type: "send_email", subject: "Got it", body: "Thanks, {{client.first_name}}." }]);

    // A second time: nothing to add or change, and nothing written.
    const once = snapshot();
    const again = await bringIn(file, "preview");
    expect(setupUnchanged(again)).toBe(true);
    const second = await bringIn(file, "apply");
    expect(setupUnchanged(second)).toBe(true);
    expect(second.areas.flatMap((a) => a.failed)).toEqual([]);
    expect(snapshot()).toBe(once);
  });

  it("updates what changed in place, matched by name, and leaves what the file doesn't have", async () => {
    await bringIn(await download(), "apply");
    const house = rowsOf("services", LIVE).find((s) => s.name === "House Washing")!;
    // Something the live site has that the test site doesn't.
    current.world.tables.services!.push({ id: "00000000-0000-4000-8000-0000000000aa", company_id: LIVE, name: "Gutter Cleaning", unit: "ea", unit_price: 99, taxable: true, active: true, sort: 9 });
    // The test site changes its price.
    current.world.tables.services!.find((s) => s.id === ids.house)!.unit_price = 475;
    const preview = await bringIn(await download(), "preview");
    expect(area(preview, "services")).toMatchObject({ added: [], changed: ["House Washing"], same: 2 });
    await bringIn(await download(), "apply");
    const after = rowsOf("services", LIVE);
    expect(after).toHaveLength(4);
    expect(after.find((s) => s.name === "House Washing")).toMatchObject({ id: house.id, unit_price: 475, picture: house.picture });
    expect(after.find((s) => s.name === "Gutter Cleaning")).toBeTruthy();
  });

  it("brings in sequences and rules turned off even when a hand-edited file says on", async () => {
    const file = await download();
    const edited = { ...file, sequences: file.sequences.map((s) => ({ ...s, enabled: true })), automations: file.automations.map((r) => ({ ...r, enabled: true })) };
    await bringIn(edited, "apply");
    expect(rowsOf("sequences", LIVE).every((s) => s.enabled === false)).toBe(true);
    expect(rowsOf("automation_rules", LIVE).every((r) => r.enabled === false)).toBe(true);
  });

  it("writes only what a setup file holds, whatever a hand-edited file adds", async () => {
    const file = await download();
    const edited = {
      ...file,
      settings: { ...file.settings, sending: { washing: "live", lights: "live" }, autopay: { enabled: true }, maps: { google_key: SECRET } },
      quote_templates: file.quote_templates.map((q) => ({ ...q, client_id: "client-1", is_template: false, status: "sent", number: 7, company_id: TEST })),
      services: file.services.map((s) => ({ ...s, company_id: TEST, id: ids.house })),
      integrations: [{ provider: "stripe", settings: { secret_key: SECRET } }],
    };
    const summary = await bringIn(edited, "apply");
    expect(area(summary, "settings").notes[0]).toBe("3 settings in the file aren't ones a setup file brings in, so they were left out.");
    const live = current.world.tables.companies!.find((c) => c.id === LIVE)!.settings;
    expect(live.sending.washing).toBe("test");
    expect(live).not.toHaveProperty("autopay");
    expect(live).not.toHaveProperty("maps");
    expect(rowsOf("quotes", LIVE)[0]).toMatchObject({ is_template: true, status: "draft", client_id: null, company_id: LIVE });
    expect(rowsOf("services", LIVE).every((s) => s.id !== ids.house)).toBe(true);
    expect(rowsOf("integrations", LIVE)).toEqual([]);
    // The test site's own rows are untouched.
    expect(rowsOf("services", TEST)).toHaveLength(3);
    expect(rowsOf("quotes", TEST)).toHaveLength(2);
  });

  it("is only for owners and admins of the business", async () => {
    const file = JSON.stringify(await download());
    current.user = OFFICE;
    for (const [method, path, body] of [["GET", "/setup-file"], ["POST", "/setup-file/preview", file], ["POST", "/setup-file/apply", file]] as const) {
      const res = await call(method, path, LIVE, body);
      expect(res.status).toBe(403);
    }
    current.user = STRANGER;
    expect((await call("GET", "/setup-file", TEST)).status).toBe(403);
    expect((await call("POST", "/setup-file/apply", LIVE, file)).status).toBe(403);
    const signedOut = await app.request("/api/setup-file", { headers: { "X-Company-Id": TEST } }, env);
    expect(signedOut.status).toBe(401);
    expect(rowsOf("services", LIVE)).toEqual([]);
  });

  it("turns away a file that isn't right, in plain words", async () => {
    const file = await download();
    const refuse = async (body: unknown, words: string | RegExp) => {
      const res = await call("POST", "/setup-file/preview", LIVE, typeof body === "string" ? body : JSON.stringify(body));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(words);
    };
    await refuse("this is not json", NOT_A_SETUP_FILE);
    await refuse({ hello: "world" }, NOT_A_SETUP_FILE);
    await refuse([1, 2, 3], NOT_A_SETUP_FILE);
    await refuse({ ...file, version: 2 }, NEWER_SETUP_FILE);
    await refuse({ ...file, services: [{ ...file.services[0], name: "" }] }, /^The setup file's price list has a problem: Every one needs a name\. If it was changed by hand, download it again\.$/);
    await refuse({ ...file, services: [{ ...file.services[0], unit_price: "lots" }] }, /^The setup file's price list has a problem: /);
    const [first, picture] = Object.entries(file.pictures)[0]!;
    await refuse({ ...file, pictures: { ...file.pictures, [first]: { ...picture, data: Buffer.from("not a picture at all, just words here").toString("base64") } } }, DAMAGED_PICTURE);
    const { [file.logo!]: _logo, ...rest } = file.pictures;
    await refuse({ ...file, pictures: rest }, MISSING_PICTURE);
    // A path on another site, where a picture's name should be.
    await refuse({ ...file, logo: `${TEST}/logo/whatever.png` }, /logo has a problem: A picture in the file is named wrongly\./);
    expect(rowsOf("services", LIVE)).toEqual([]);
  });

  it("turns away a file over the size limit before reading it", async () => {
    const res = await call("POST", "/setup-file/apply", LIVE, "x".repeat(41 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe("That setup file is too large. A setup file can be up to 40 MB.");
  });

  it("reports a thing that can't be brought in, and brings in the rest", async () => {
    const file = await download();
    const edited = { ...file, checklists: [...file.checklists, { ...file.checklists[0]!, name: "Empty", items: [] }], automations: [...file.automations, { ...file.automations[0]!, name: "No actions", template_key: null, actions: [] }] };
    const summary = await bringIn(edited, "apply");
    expect(area(summary, "checklists")).toMatchObject({ added: ["Before leaving"], failed: [{ name: "Empty", error: "Add at least one item." }] });
    expect(area(summary, "automations").failed).toEqual([{ name: "No actions", error: "Add at least one action." }]);
    expect(rowsOf("checklist_templates", LIVE).map((c) => c.name)).toEqual(["Before leaving"]);
  });
});

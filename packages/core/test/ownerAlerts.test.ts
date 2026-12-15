/**
 * Approved quotes and payments reach the owner by text and email (notifications.ts, topic "sales"):
 * the automation rules that tell the office a client said yes, asked for changes or paid make
 * notifications of their own kinds, and owners get them by text too until they choose otherwise.
 */
import { describe, expect, it } from "vitest";
import { automationNoticeKind, DEFAULT_NOTIFICATION_PREFS, defaultNotificationPrefs, notificationTopic, NOTIFICATION_TOPICS } from "../src/notifications";
import { translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";

describe("approved quotes and payments", () => {
  it("gives the rules for a quote approved, changes asked for and a payment kinds of their own", () => {
    expect(automationNoticeKind("quote.approved", "quote")).toBe("quote_approved");
    expect(automationNoticeKind("quote.changes_requested", "quote")).toBe("quote_changes");
    expect(automationNoticeKind("invoice.paid", "invoice")).toBe("invoice_paid");
    expect(automationNoticeKind("payment.received", "invoice")).toBe("payment_received");
    // Every other rule keeps its subject's type, as before.
    expect(automationNoticeKind("quote.sent", "quote")).toBe("quote");
    expect(automationNoticeKind("request.created", "request")).toBe("request");
    expect(automationNoticeKind(undefined, "job")).toBe("job");
  });

  it("puts them under a topic of their own, and the rest of the rules' notices under Other alerts", () => {
    expect(NOTIFICATION_TOPICS.find((t) => t.key === "sales")).toEqual({ key: "sales", label: "Approved quotes and payments", hint: "A client approves a quote or asks for changes, or pays an invoice" });
    expect(["quote_approved", "quote_changes", "invoice_paid", "payment_received"].map(notificationTopic)).toEqual(["sales", "sales", "sales", "sales"]);
    expect(["quote", "invoice", "request"].map(notificationTopic)).toEqual(["alerts", "alerts", "alerts"]);
  });

  it("sends them by email and push to everyone, and by text to owners, until they choose", () => {
    expect(DEFAULT_NOTIFICATION_PREFS.email).toContain("sales");
    expect(DEFAULT_NOTIFICATION_PREFS.push).toContain("sales");
    expect(DEFAULT_NOTIFICATION_PREFS.sms).toEqual(["jobs"]);
    expect(defaultNotificationPrefs("owner").sms).toEqual(["jobs", "sales"]);
    expect(defaultNotificationPrefs("owner").email).toEqual(DEFAULT_NOTIFICATION_PREFS.email);
    for (const role of ["admin", "office", "field_crew", null, undefined]) expect(defaultNotificationPrefs(role)).toBe(DEFAULT_NOTIFICATION_PREFS);
  });

  it("has the topic's words in Spanish", () => {
    installSpanish();
    const t = translator("es");
    expect(t("Approved quotes and payments")).toBe("Cotizaciones aprobadas y pagos");
    expect(t("A client approves a quote or asks for changes, or pays an invoice")).toBe("Un cliente aprueba una cotización o pide cambios, o paga una factura");
  });
});

import type { Enquiry } from "@workspace/db";
import { logger } from "./logger";
import { CATEGORY_LABELS } from "./categories";
import { istDateParts } from "./ids";

/**
 * Optional owner notification, sent only AFTER the enquiry is persisted.
 *
 * Honesty rules (spec §7):
 * - Disabled unless credentials are configured; a disabled notifier is logged
 *   once and never pretends to send.
 * - Returns true ONLY when the provider confirms delivery with a 2xx.
 * - Never throws: a notification failure can never affect a stored enquiry.
 *
 * Providers (both optional, env-configured — no secrets in code):
 * - Mailjet transactional API  : MAILJET_API_KEY + MAILJET_SECRET_KEY
 *   (Gravity catalog "Mailjet" — install vars: MAILJET_API_KEY, MAILJET_SECRET_KEY)
 * - Generic JSON webhook       : NOTIFY_WEBHOOK_URL (any internal hook)
 * Recipient: NOTIFY_TO_EMAIL (required for either provider).
 */

let announcedDisabled = false;

export type NotifierMode = "disabled" | "mailjet" | "webhook";

export function notifierMode(): NotifierMode {
  const to = process.env.NOTIFY_TO_EMAIL?.trim();
  if (!to) return "disabled";
  if (process.env.MAILJET_API_KEY && process.env.MAILJET_SECRET_KEY) {
    return "mailjet";
  }
  if (process.env.NOTIFY_WEBHOOK_URL?.trim()) return "webhook";
  return "disabled";
}

function notificationText(enquiry: Enquiry): { subject: string; text: string } {
  const { date, time } = istDateParts(enquiry.createdAt);
  const category =
    CATEGORY_LABELS[enquiry.category as keyof typeof CATEGORY_LABELS] ??
    enquiry.category;
  const subject = `[${enquiry.enquiryId}] ${category} — ${enquiry.fullName}`;
  const text = [
    `New portfolio enquiry received.`,
    ``,
    `Enquiry ID:      ${enquiry.enquiryId}`,
    `Category:        ${category}`,
    `Name:            ${enquiry.fullName}`,
    `Email:           ${enquiry.email ?? "(no reply requested)"}`,
    `Purpose:         ${contactPurpose(enquiry)}`,
    `Submitted at:    ${date} ${time} IST`,
    ``,
    `Open the admin dashboard to review, reply, and export the spreadsheet.`,
  ].join("\n");
  return { subject, text };
}

function contactPurpose(enquiry: Enquiry): string {
  return enquiry.contactPurpose ?? "General";
}

async function sendViaMailjet(
  subject: string,
  text: string,
): Promise<boolean> {
  const key = process.env.MAILJET_API_KEY!;
  const secret = process.env.MAILJET_SECRET_KEY!;
  const to = process.env.NOTIFY_TO_EMAIL!;
  const from = process.env.NOTIFY_FROM_EMAIL?.trim() || to;
  try {
    const response = await fetch("https://api.mailjet.com/v3.1/send", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        Messages: [
          {
            From: { Email: from, Name: "Portfolio Enquiries" },
            To: [{ Email: to }],
            Subject: subject,
            TextPart: text,
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch (err) {
    logger.warn({ err }, "Mailjet notification failed");
    return false;
  }
}

async function sendViaWebhook(
  subject: string,
  text: string,
  enquiry: Enquiry,
): Promise<boolean> {
  try {
    const response = await fetch(process.env.NOTIFY_WEBHOOK_URL!, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject,
        text,
        enquiryId: enquiry.enquiryId,
        category: enquiry.category,
        name: enquiry.fullName,
        purpose: contactPurpose(enquiry),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch (err) {
    logger.warn({ err }, "Webhook notification failed");
    return false;
  }
}

/**
 * Best-effort owner notification. Returns true only when the configured
 * provider confirms success; callers may persist `notifiedAt` in that case.
 */
export async function notifyOwner(enquiry: Enquiry): Promise<boolean> {
  const mode = notifierMode();
  if (mode === "disabled") {
    if (!announcedDisabled) {
      announcedDisabled = true;
      logger.info(
        "Email notifications are disabled (NOTIFY_TO_EMAIL / provider credentials not set). Enquiries are still stored and exported normally.",
      );
    }
    return false;
  }

  const { subject, text } = notificationText(enquiry);
  const delivered =
    mode === "mailjet"
      ? await sendViaMailjet(subject, text)
      : await sendViaWebhook(subject, text, enquiry);

  if (delivered) {
    logger.info({ enquiryId: enquiry.enquiryId }, "Owner notification delivered");
  } else {
    logger.warn(
      { enquiryId: enquiry.enquiryId, mode },
      "Owner notification NOT delivered (provider reported failure; enquiry remains stored)",
    );
  }
  return delivered;
}

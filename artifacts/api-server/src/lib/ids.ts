import { randomBytes } from "node:crypto";

/** Asia/Kolkata is the canonical timezone for enquiry identifiers/timestamps. */
export const APP_TIMEZONE = "Asia/Kolkata";

/** Calendar date in Asia/Kolkata as YYYY-MM-DD. */
export function istDateParts(date: Date): { date: string; time: string } {
  const d = new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const t = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return { date: d, time: t };
}

/**
 * Unique public enquiry identifier, e.g. ENQ-20261017-4F2A. The date segment
 * uses the Asia/Kolkata calendar day so IDs match the owner's local dates.
 */
export function generateEnquiryId(now = new Date()): string {
  const { date } = istDateParts(now);
  const suffix = randomBytes(2).toString("hex").toUpperCase();
  return `ENQ-${date.replace(/-/g, "")}-${suffix}`;
}

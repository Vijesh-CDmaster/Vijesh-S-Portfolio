import {
  ENQUIRY_CATEGORIES,
  insertEnquirySchema,
  type EnquiryCategory,
  type InsertEnquiry,
} from "@workspace/db";
import { FIELD_LABELS, CATEGORY_LABELS, requiredFieldsFor } from "./categories";

/**
 * Server-side validation for POST /api/enquiries.
 *
 * Layer 1: the drizzle-zod insert schema (types + column length limits).
 * Layer 2: per-category required fields (spec §2).
 * Layer 3: email / URL / free-text limits.
 *
 * All messages are keyed by field name so the form can show them inline while
 * preserving whatever the visitor already typed.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_TEXT = 6000;
const URL_FIELDS = ["website", "profileUrl", "referenceLinks"] as const;

export type ValidationSuccess = {
  ok: true;
  category: EnquiryCategory;
  data: InsertEnquiry;
};
export type ValidationFailure = {
  ok: false;
  errors: Record<string, string>;
};
export type ValidationResult = ValidationSuccess | ValidationFailure;

function label(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

function fail(field: string, message: string): ValidationFailure {
  return { ok: false, errors: { [field]: message } };
}

function looksLikeMultiUrl(value: string): string | null {
  // Reference links may be separated by spaces, commas, or new lines.
  const tokens = value
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return "Please include at least one link.";
  for (const token of tokens) {
    if (!/^https?:\/\//i.test(token)) {
      return `"${token.slice(0, 60)}" must start with http:// or https://.`;
    }
    try {
      new URL(token);
    } catch {
      return `"${token.slice(0, 60)}" is not a valid URL.`;
    }
  }
  return null;
}

export function validateEnquiryPayload(
  payload: unknown,
): ValidationResult {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { ok: false, errors: { _form: "Invalid submission payload." } };
  }
  const raw = payload as Record<string, unknown>;

  const category = String(raw.category ?? "").trim() as EnquiryCategory;
  if (!ENQUIRY_CATEGORIES.includes(category)) {
    return fail("category", "Please choose a visitor category.");
  }

  // Layer 1 — structural validation from the drizzle-zod insert schema.
  const base = insertEnquirySchema.safeParse(raw);
  if (!base.success) {
    const errors: Record<string, string> = {};
    for (const issue of base.error.issues) {
      const field = String(issue.path[0] ?? "_form");
      errors[field] =
        issue.code === "too_big" && typeof issue.maximum === "number"
          ? `${label(field)} must be at most ${issue.maximum} characters.`
          : `${label(field)} looks invalid.`;
    }
    return { ok: false, errors };
  }

  // Normalize: trim strings, blank optional fields become NULL in storage.
  const data = { ...base.data, category } as InsertEnquiry;
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed === "") {
        delete (data as Record<string, unknown>)[key];
      } else if (key === "email") {
        (data as Record<string, unknown>)[key] = trimmed.toLowerCase();
      } else if (trimmed.length > MAX_TEXT) {
        return fail(
          key,
          `${label(key)} must be at most ${MAX_TEXT} characters.`,
        );
      }
    }
  }

  // Layer 2 — per-category required fields (spec §2).
  const record = data as unknown as Record<string, unknown>;
  for (const field of requiredFieldsFor(category, record)) {
    const value = record[field];
    if (value === undefined || value === null || value === "") {
      return fail(field, `${label(field)} is required.`);
    }
  }

  // Layer 3 — email format (required for every category except General).
  const email = record.email;
  if (email === undefined || email === "") {
    if (category !== "general") {
      return fail("email", "Email address is required.");
    }
  } else if (!EMAIL_RE.test(String(email))) {
    return fail("email", "Please enter a valid email address.");
  }

  // Layer 3 — URL fields must be absolute, parseable URLs.
  for (const field of URL_FIELDS) {
    const value = record[field];
    if (value === undefined || value === "") continue;
    const textValue = String(value);
    if (field === "referenceLinks") {
      const problem = looksLikeMultiUrl(textValue);
      if (problem) return fail(field, problem);
      continue;
    }
    if (!/^https?:\/\//i.test(textValue)) {
      return fail(
        field,
        `${label(field)} must start with http:// or https://.`,
      );
    }
    try {
      new URL(textValue);
    } catch {
      return fail(field, `${label(field)} is not a valid URL.`);
    }
  }

  return { ok: true, category, data };
}

/** Compact, human-readable summary used in owner notification emails. */
export function describeEnquiry(data: InsertEnquiry): string {
  const lines = [
    `Category: ${CATEGORY_LABELS[data.category as EnquiryCategory] ?? data.category}`,
    `Name: ${data.fullName ?? "-"}`,
    `Email: ${data.email ?? "(no reply requested)"}`,
    `Purpose: ${data.contactPurpose ?? "-"}`,
  ];
  return lines.join("\n");
}

import { Router, type Request, type Response } from "express";
import { asc, eq } from "drizzle-orm";
import {
  db,
  enquiriesTable,
  type Enquiry,
  type InsertEnquiry,
} from "@workspace/db";
import { logger } from "../lib/logger";
import { validateEnquiryPayload } from "../lib/enquiryValidation";
import { generateEnquiryId } from "../lib/ids";
import { consumeRateLimit } from "../lib/rateLimit";
import { syncSpreadsheet } from "../lib/spreadsheet";
import { notifyOwner } from "../lib/notify";

const router: Router = Router();

const CLIENT_ID_RE = /^[A-Za-z0-9-]{16,64}$/;

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "23505"
  );
}

type InsertOutcome = { created: boolean; row: Enquiry };

/**
 * Idempotent insert: the client generates a submission id, and the unique
 * index on client_submission_id turns a repeated retry into a read of the
 * original row — never a duplicate enquiry (spec §4).
 */
async function insertIdempotent(
  data: InsertEnquiry,
  clientSubmissionId: string,
): Promise<InsertOutcome> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const [row] = await db
        .insert(enquiriesTable)
        .values({
          ...data,
          enquiryId: generateEnquiryId(),
          clientSubmissionId,
        })
        .returning();
      if (!row) throw new Error("Insert returned no row");
      return { created: true, row };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Could be a retried submission OR an (unlikely) enquiry-id collision.
      const [existing] = await db
        .select()
        .from(enquiriesTable)
        .where(eq(enquiriesTable.clientSubmissionId, clientSubmissionId))
        .limit(1);
      if (existing) return { created: false, row: existing };
      lastError = err;
    }
  }
  throw lastError;
}

/** Rebuild the spreadsheet from the full table (lossless, dedup-safe). */
async function rebuildSpreadsheet(): Promise<void> {
  try {
    const rows = await db
      .select()
      .from(enquiriesTable)
      .orderBy(asc(enquiriesTable.createdAt), asc(enquiriesTable.id));
    const persisted = await syncSpreadsheet(rows);
    if (!persisted) {
      logger.warn(
        "Spreadsheet file sync failed — the enquiry is safe in Postgres and the file will rebuild on the next submission or export.",
      );
    }
  } catch (err) {
    logger.warn({ err }, "Spreadsheet rebuild error (enquiry remains stored)");
  }
}

router.post("/", async (req: Request, res: Response) => {
  const body =
    typeof req.body === "object" && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};

  // Honeypot (spec §3): invisible to humans; bots fill it and are dropped
  // with a plausible-looking success so they do not adapt.
  const gotcha = body._gotcha;
  if (typeof gotcha === "string" && gotcha.trim() !== "") {
    res.status(201).json({ ok: true, enquiryId: generateEnquiryId() });
    return;
  }

  // Rate limiting (spec §3), keyed on a salted hash of the address.
  const rate = await consumeRateLimit(req.ip ?? "unknown");
  if (!rate.allowed) {
    res.setHeader("Retry-After", "3600");
    res.status(429).json({
      ok: false,
      error:
        "Too many submissions from your connection. Please try again later, or email me directly.",
    });
    return;
  }

  const clientSubmissionId =
    typeof body.clientSubmissionId === "string"
      ? body.clientSubmissionId.trim()
      : "";
  if (!CLIENT_ID_RE.test(clientSubmissionId)) {
    res.status(400).json({
      ok: false,
      errors: {
        _form: "Missing submission identifier. Please reload the page and try again.",
      },
    });
    return;
  }

  // Server-side validation (spec §3): schema + per-category required +
  // email/URL formats. Errors are keyed by field so the form can show them
  // inline while preserving the visitor's input.
  const validation = validateEnquiryPayload(body);
  if (!validation.ok) {
    res.status(400).json({ ok: false, errors: validation.errors });
    return;
  }

  const { created, row } = await insertIdempotent(
    validation.data,
    clientSubmissionId,
  );

  if (created) {
    // Persist first (done above), then derive the spreadsheet — a file
    // failure can never lose the enquiry (spec §5).
    await rebuildSpreadsheet();

    // Owner notification runs only after persistence, never blocks the
    // response, and records notifiedAt only on confirmed delivery (spec §7).
    void notifyOwner(row)
      .then(async (delivered) => {
        if (!delivered) return;
        try {
          await db
            .update(enquiriesTable)
            .set({ notifiedAt: new Date() })
            .where(eq(enquiriesTable.id, row.id));
        } catch (err) {
          logger.warn({ err }, "Could not record notification timestamp");
        }
      })
      .catch((err: unknown) => logger.warn({ err }, "Notification step failed"));
  }

  res.status(created ? 201 : 200).json({
    ok: true,
    enquiryId: row.enquiryId,
    duplicate: !created,
  });
});

export default router;

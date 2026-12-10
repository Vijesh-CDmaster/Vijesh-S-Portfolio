import { Router, type Request, type Response } from "express";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  lt,
  or,
} from "drizzle-orm";
import {
  ENQUIRY_CATEGORIES,
  ENQUIRY_PRIORITIES,
  ENQUIRY_STATUSES,
  db,
  enquiriesTable,
  enquiryPrioritySchema,
  enquiryStatusSchema,
} from "@workspace/db";
import { requireAdmin } from "../lib/adminAuth";
import { buildSpreadsheetBuffer, persistSpreadsheet } from "../lib/spreadsheet";
import { logger } from "../lib/logger";

/**
 * Private enquiry management API. Every route is behind `requireAdmin`
 * (bearer token from ADMIN_TOKEN) and marked no-store — contact records must
 * never be exposed to unauthenticated visitors or cached intermediaries.
 */

const router: Router = Router();
router.use(requireAdmin);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NOTES = 6000;

function q(req: Request, key: string): string | undefined {
  const value = req.query[key];
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return undefined;
}

/** YYYY-MM-DD interpreted as Asia/Kolkata midnight (owner-local dates). */
function istDayStart(value: string): Date | null {
  if (!DATE_RE.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00+05:30`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function istDayEndExclusive(value: string): Date | null {
  const start = istDayStart(value);
  if (!start) return null;
  return new Date(start.getTime() + 24 * 60 * 60 * 1000);
}

function escapeLike(value: string): string {
  return value.replace(/([%_\\])/g, "\\$1");
}

/** Express 5 path params may be string | string[] (repeatable params). */
function pathId(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? (raw[0] ?? "") : raw;
}

/** GET /api/admin/stats — totals by category, status, and priority. */
router.get("/stats", async (_req: Request, res: Response) => {
  const [totalRow, categoryRows, statusRows, priorityRows] =
    await Promise.all([
      db.select({ value: count() }).from(enquiriesTable),
      db
        .select({ key: enquiriesTable.category, value: count() })
        .from(enquiriesTable)
        .groupBy(enquiriesTable.category),
      db
        .select({ key: enquiriesTable.status, value: count() })
        .from(enquiriesTable)
        .groupBy(enquiriesTable.status),
      db
        .select({ key: enquiriesTable.priority, value: count() })
        .from(enquiriesTable)
        .groupBy(enquiriesTable.priority),
    ]);

  const zeroFill = (keys: readonly string[]) =>
    Object.fromEntries(keys.map((k) => [k, 0])) as Record<string, number>;

  const byCategory = zeroFill(ENQUIRY_CATEGORIES);
  const byStatus = zeroFill(ENQUIRY_STATUSES);
  const byPriority = zeroFill(ENQUIRY_PRIORITIES);
  for (const r of categoryRows) byCategory[r.key] = Number(r.value);
  for (const r of statusRows) byStatus[r.key] = Number(r.value);
  for (const r of priorityRows) byPriority[r.key] = Number(r.value);

  res.json({
    ok: true,
    total: Number(totalRow[0]?.value ?? 0),
    byCategory,
    byStatus,
    byPriority,
  });
});

/** GET /api/admin/list — search + filters + pagination. */
router.get("/list", async (req: Request, res: Response) => {
  const search = q(req, "search");
  const category = q(req, "category");
  const status = q(req, "status");
  const purpose = q(req, "purpose");
  const from = q(req, "from");
  const to = q(req, "to");

  if (category && !ENQUIRY_CATEGORIES.includes(category as never)) {
    res.status(400).json({ ok: false, error: "Unknown visitor category." });
    return;
  }
  if (status && !ENQUIRY_STATUSES.includes(status as never)) {
    res.status(400).json({ ok: false, error: "Unknown status." });
    return;
  }

  const conditions = [];
  if (category) conditions.push(eq(enquiriesTable.category, category));
  if (status) conditions.push(eq(enquiriesTable.status, status));
  if (purpose) {
    conditions.push(
      ilike(enquiriesTable.contactPurpose, `%${escapeLike(purpose)}%`),
    );
  }
  if (search) {
    const pattern = `%${escapeLike(search)}%`;
    conditions.push(
      or(
        ilike(enquiriesTable.fullName, pattern),
        ilike(enquiriesTable.email, pattern),
        ilike(enquiriesTable.organization, pattern),
        ilike(enquiriesTable.enquiryId, pattern),
      ),
    );
  }
  if (from) {
    const start = istDayStart(from);
    if (!start) {
      res.status(400).json({ ok: false, error: "Invalid start date." });
      return;
    }
    conditions.push(gte(enquiriesTable.createdAt, start));
  }
  if (to) {
    const end = istDayEndExclusive(to);
    if (!end) {
      res.status(400).json({ ok: false, error: "Invalid end date." });
      return;
    }
    conditions.push(lt(enquiriesTable.createdAt, end));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const page = Math.max(1, Number(q(req, "page") ?? "1") || 1);
  const pageSize = Math.min(
    200,
    Math.max(1, Number(q(req, "pageSize") ?? "50") || 50),
  );

  const [rows, totalRow] = await Promise.all([
    db
      .select()
      .from(enquiriesTable)
      .where(where)
      .orderBy(desc(enquiriesTable.createdAt), desc(enquiriesTable.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ value: count() }).from(enquiriesTable).where(where),
  ]);

  res.json({
    ok: true,
    rows,
    total: Number(totalRow[0]?.value ?? 0),
    page,
    pageSize,
  });
});

/** GET /api/admin/export.xlsx — latest spreadsheet, built from Postgres.
 *  Registered BEFORE the /:id route so it is never captured as an id. */
router.get("/export.xlsx", async (_req: Request, res: Response) => {
  const rows = await db
    .select()
    .from(enquiriesTable)
    .orderBy(asc(enquiriesTable.createdAt), asc(enquiriesTable.id));

  const buffer = await buildSpreadsheetBuffer(rows);

  // Keep the stable on-disk copy in sync too — best-effort only; the
  // response below already carries the authoritative file.
  const persisted = await persistSpreadsheet(buffer);
  if (!persisted) {
    logger.warn("Export succeeded but persisting the file copy failed");
  }

  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="portfolio_contact_enquiries.xlsx"',
  );
  res.setHeader("Cache-Control", "no-store");
  res.send(buffer);
});

/** GET /api/admin/:id — full detail of one enquiry. */
router.get("/:id", async (req: Request, res: Response) => {
  const [row] = await db
    .select()
    .from(enquiriesTable)
    .where(eq(enquiriesTable.enquiryId, pathId(req)))
    .limit(1);
  if (!row) {
    res.status(404).json({ ok: false, error: "Enquiry not found." });
    return;
  }
  res.json({ ok: true, enquiry: row });
});

/** PATCH /api/admin/:id — update status, priority, dates, internal notes. */
router.patch("/:id", async (req: Request, res: Response) => {
  const raw =
    typeof req.body === "object" && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};

  const updates: Partial<typeof enquiriesTable.$inferInsert> = {};

  if ("status" in raw) {
    const parsed = enquiryStatusSchema.safeParse(raw.status);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: "Invalid status value." });
      return;
    }
    updates.status = parsed.data;
  }
  if ("priority" in raw) {
    const parsed = enquiryPrioritySchema.safeParse(raw.priority);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: "Invalid priority value." });
      return;
    }
    updates.priority = parsed.data;
  }
  for (const key of ["followUpDate", "lastResponseDate"] as const) {
    if (key in raw) {
      const value = raw[key];
      if (value === null || value === "") {
        updates[key] = null;
      } else if (typeof value === "string") {
        const parsed = istDayStart(value);
        if (!parsed) {
          res
            .status(400)
            .json({ ok: false, error: `${key} must be a YYYY-MM-DD date.` });
          return;
        }
        updates[key] = parsed;
      } else {
        res.status(400).json({ ok: false, error: `${key} must be a date.` });
        return;
      }
    }
  }
  if ("internalNotes" in raw) {
    const value = raw.internalNotes;
    if (value === null || value === "") {
      updates.internalNotes = null;
    } else if (typeof value === "string" && value.length <= MAX_NOTES) {
      updates.internalNotes = value.trim() || null;
    } else {
      res.status(400).json({
        ok: false,
        error: `Internal notes must be text of at most ${MAX_NOTES} characters.`,
      });
      return;
    }
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ ok: false, error: "No changes provided." });
    return;
  }

  const [row] = await db
    .update(enquiriesTable)
    .set(updates)
    .where(eq(enquiriesTable.enquiryId, pathId(req)))
    .returning();
  if (!row) {
    res.status(404).json({ ok: false, error: "Enquiry not found." });
    return;
  }
  res.json({ ok: true, enquiry: row });
});

export default router;

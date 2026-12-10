import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import type { Enquiry } from "@workspace/db";
import { APP_TIMEZONE, istDateParts } from "./ids";
import { CATEGORY_LABELS } from "./categories";

/**
 * Excel export for portfolio enquiries.
 *
 * The spreadsheet is always DERIVED from the persisted Postgres rows (never
 * the other way around), so a missing, corrupted, or partially written file
 * can be rebuilt losslessly and a failed write can never lose an enquiry.
 *
 * Layout: the 36 required columns (spec §4) in order, plus a trailing
 * "Business Type" column so Client-category business type data (spec §2.4)
 * is not silently dropped.
 */

export const SPREADSHEET_FILENAME = "portfolio_contact_enquiries.xlsx";

export function spreadsheetPath(): string {
  return (
    process.env.SPREADSHEET_PATH ??
    path.resolve(process.cwd(), "data", SPREADSHEET_FILENAME)
  );
}

type ColumnDef = {
  header: string;
  width: number;
  value: (e: Enquiry) => string | null;
};

const text = (key: keyof Enquiry) => (e: Enquiry): string | null => {
  const v = e[key];
  return v === null || v === undefined ? null : String(v);
};
const dateOf = (v: Date | null): string | null =>
  v ? istDateParts(v).date : null;

const COLUMNS: ColumnDef[] = [
  { header: "Enquiry ID", width: 20, value: (e) => e.enquiryId },
  { header: "Submission Date", width: 16, value: (e) => istDateParts(e.createdAt).date },
  { header: "Submission Time", width: 14, value: (e) => istDateParts(e.createdAt).time },
  {
    header: "Visitor Category",
    width: 28,
    value: (e) => CATEGORY_LABELS[e.category as keyof typeof CATEGORY_LABELS] ?? e.category,
  },
  { header: "Contact Purpose", width: 22, value: text("contactPurpose") },
  { header: "Full Name", width: 22, value: text("fullName") },
  { header: "Email Address", width: 30, value: text("email") },
  { header: "Designation / Current Role", width: 24, value: text("designation") },
  { header: "Company / Organization / Team", width: 28, value: text("organization") },
  { header: "Company or Professional Website", width: 30, value: text("website") },
  { header: "Opportunity Type", width: 16, value: text("opportunityType") },
  { header: "Job Title", width: 24, value: text("jobTitle") },
  { header: "Job Description", width: 44, value: text("jobDescription") },
  { header: "Work Mode", width: 12, value: text("workMode") },
  { header: "Startup Stage", width: 16, value: text("startupStage") },
  { header: "Product / Project Description", width: 44, value: text("projectDescription") },
  { header: "Required Technologies", width: 30, value: text("requiredTechnologies") },
  { header: "Expected Contribution", width: 24, value: text("expectedContribution") },
  { header: "Engagement Model", width: 20, value: text("engagementModel") },
  { header: "Budget Range", width: 16, value: text("budgetRange") },
  { header: "Compensation Range", width: 18, value: text("compensationRange") },
  { header: "Expected Start Date", width: 18, value: text("expectedStartDate") },
  { header: "Deadline / Timeline", width: 18, value: text("deadline") },
  { header: "Required Features", width: 36, value: text("requiredFeatures") },
  { header: "Skills", width: 28, value: text("skills") },
  { header: "Availability", width: 18, value: text("availability") },
  { header: "Guidance Topic", width: 30, value: text("guidanceTopic") },
  { header: "Communication Method", width: 18, value: text("communicationMethod") },
  { header: "Existing Website / Reference Links", width: 32, value: text("referenceLinks") },
  { header: "GitHub / LinkedIn / Portfolio URL", width: 32, value: text("profileUrl") },
  { header: "Additional Message", width: 44, value: text("additionalMessage") },
  { header: "Enquiry Status", width: 16, value: text("status") },
  { header: "Priority", width: 12, value: text("priority") },
  { header: "Last Response Date", width: 18, value: (e) => dateOf(e.lastResponseDate) },
  { header: "Follow-up Date", width: 16, value: (e) => dateOf(e.followUpDate) },
  { header: "Internal Notes", width: 36, value: text("internalNotes") },
  // Not in the required 36-column list, kept last so all required columns
  // retain their exact order while Client-category business type is stored.
  { header: "Business Type", width: 20, value: text("businessType") },
];

/**
 * Neutralize values that spreadsheet apps would otherwise execute as formulas
 * (CSV/Excel formula injection, OWASP): prefix with an apostrophe.
 */
function guard(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function cell(value: string | null): string | null {
  if (value === null || value === "") return null;
  return guard(value);
}

/** Build the workbook entirely from persisted rows. */
export async function buildSpreadsheetBuffer(
  rows: Enquiry[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Vijesh Portfolio — Contact Enquiries";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Enquiries", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  sheet.columns = COLUMNS.map((c) => ({ header: c.header, key: c.header, width: c.width }));

  // Professional header row: bold, filled, filtered.
  const headerRow = sheet.getRow(1);
  headerRow.height = 22;
  headerRow.eachCell((c) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    c.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1F2937" },
    };
    c.alignment = { vertical: "middle", horizontal: "left" };
    c.border = { bottom: { style: "thin", color: { argb: "FF94A3B8" } } };
  });

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: COLUMNS.length },
  };

  for (const enquiry of rows) {
    const values = COLUMNS.map((c) => cell(c.value(enquiry)));
    sheet.addRow(values);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/**
 * Persist the built workbook to its stable path. Returns false on failure so
 * callers can log the problem — the enquiry itself is already safe in
 * Postgres, and the next sync rebuilds the file from the database.
 */
export async function persistSpreadsheet(buffer: Buffer): Promise<boolean> {
  try {
    const target = spreadsheetPath();
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, buffer);
    return true;
  } catch {
    return false;
  }
}

/** Rebuild the spreadsheet from all persisted rows and persist it. */
export async function syncSpreadsheet(rows: Enquiry[]): Promise<boolean> {
  try {
    const buffer = await buildSpreadsheetBuffer(rows);
    return await persistSpreadsheet(buffer);
  } catch {
    return false;
  }
}

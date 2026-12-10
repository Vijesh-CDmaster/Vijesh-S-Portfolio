import {
  index,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Visitor enquiries submitted through the portfolio contact form.
 *
 * One row per enquiry; the Excel spreadsheet
 * (portfolio_contact_enquiries.xlsx) is always derived from this table so a
 * lost or corrupted file can never lose data.
 */

export const ENQUIRY_CATEGORIES = [
  "recruiter",
  "technical_team",
  "founder",
  "client",
  "developer_student",
  "mentor",
  "general",
] as const;

export const enquiryCategorySchema = z.enum(ENQUIRY_CATEGORIES);
export type EnquiryCategory = z.infer<typeof enquiryCategorySchema>;

export const ENQUIRY_STATUSES = [
  "New",
  "Reviewed",
  "Replied",
  "In Discussion",
  "Closed",
] as const;

export const enquiryStatusSchema = z.enum(ENQUIRY_STATUSES);

export const ENQUIRY_PRIORITIES = ["Low", "Normal", "High", "Urgent"] as const;
export const enquiryPrioritySchema = z.enum(ENQUIRY_PRIORITIES);

export const enquiriesTable = pgTable(
  "enquiries",
  {
    id: serial("id").primaryKey(),
    /** Stable public identifier, e.g. ENQ-20261017-4F2A. */
    enquiryId: varchar("enquiry_id", { length: 32 }).notNull().unique(),
    /**
     * Client-generated UUID used for idempotency: a retried submission of the
     * same form input maps back to the original row instead of a duplicate.
     */
    clientSubmissionId: varchar("client_submission_id", { length: 64 })
      .notNull()
      .unique(),

    category: varchar("category", { length: 32 }).notNull(),
    contactPurpose: text("contact_purpose"),

    fullName: varchar("full_name", { length: 200 }).notNull(),
    email: varchar("email", { length: 320 }),
    designation: text("designation"),
    organization: text("organization"),
    website: text("website"),

    opportunityType: text("opportunity_type"),
    jobTitle: text("job_title"),
    jobDescription: text("job_description"),
    workMode: text("work_mode"),

    startupStage: text("startup_stage"),
    businessType: text("business_type"),
    projectDescription: text("project_description"),
    requiredTechnologies: text("required_technologies"),
    expectedContribution: text("expected_contribution"),
    engagementModel: text("engagement_model"),

    budgetRange: text("budget_range"),
    compensationRange: text("compensation_range"),
    expectedStartDate: text("expected_start_date"),
    deadline: text("deadline"),
    requiredFeatures: text("required_features"),
    skills: text("skills"),
    availability: text("availability"),
    guidanceTopic: text("guidance_topic"),
    communicationMethod: text("communication_method"),

    referenceLinks: text("reference_links"),
    profileUrl: text("profile_url"),
    additionalMessage: text("additional_message"),

    status: varchar("status", { length: 16 }).notNull().default("New"),
    priority: varchar("priority", { length: 16 }).notNull().default("Normal"),
    lastResponseDate: timestamp("last_response_date", { withTimezone: true }),
    followUpDate: timestamp("follow_up_date", { withTimezone: true }),
    internalNotes: text("internal_notes"),

    /** Populated only when the owner has configured an email notifier. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("enquiries_client_submission_id_idx").on(
      table.clientSubmissionId,
    ),
    index("enquiries_category_idx").on(table.category),
    index("enquiries_status_idx").on(table.status),
    index("enquiries_created_at_idx").on(table.createdAt),
  ],
);

/**
 * Input accepted by POST /api/enquiries. System columns (ids, status,
 * priority, timestamps) are server-owned and omitted; per-category required
 * fields are enforced on top of this base schema in the API layer.
 */
export const insertEnquirySchema = createInsertSchema(enquiriesTable).omit({
  id: true,
  enquiryId: true,
  clientSubmissionId: true,
  status: true,
  priority: true,
  lastResponseDate: true,
  followUpDate: true,
  internalNotes: true,
  notifiedAt: true,
  createdAt: true,
});

export type InsertEnquiry = z.infer<typeof insertEnquirySchema>;
export type Enquiry = typeof enquiriesTable.$inferSelect;

import { integer, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";

/**
 * Fixed-window counters for the public enquiry endpoint. Kept in Postgres so
 * the limit holds across restarts and multiple API instances. Only a salted
 * hash of the client address is stored — raw IPs never touch the database.
 */
export const enquiryRateLimitsTable = pgTable("enquiry_rate_limits", {
  ipHash: varchar("ip_hash", { length: 64 }).primaryKey(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  count: integer("count").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export type EnquiryRateLimit = typeof enquiryRateLimitsTable.$inferSelect;

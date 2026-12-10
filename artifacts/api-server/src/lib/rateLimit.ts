import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, enquiryRateLimitsTable } from "@workspace/db";

/**
 * Database-backed fixed-window rate limiter for the public enquiry endpoint.
 * Counters live in Postgres so limits hold across restarts and instances, and
 * only a salted hash of the client address is stored — raw IPs are never
 * persisted.
 */

const WINDOW_MS = 60 * 60 * 1000; // 1 hour
const DEFAULT_LIMIT = 10;

function maxPerWindow(): number {
  const raw = Number(process.env.ENQUIRY_RATE_LIMIT);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_LIMIT;
}

export async function consumeRateLimit(
  ip: string,
): Promise<{ allowed: boolean; remaining: number }> {
  const limit = maxPerWindow();
  const salt = process.env.RATE_LIMIT_SALT ?? "portfolio-enquiry-rate-v1";
  const ipHash = createHash("sha256")
    .update(`${salt}|${ip}`)
    .digest("hex");

  const now = new Date();
  const expires = new Date(now.getTime() + WINDOW_MS);
  const stale = sql`${enquiryRateLimitsTable.windowStart} < ${now}`;

  const [row] = await db
    .insert(enquiryRateLimitsTable)
    .values({ ipHash, windowStart: now, count: 1, expiresAt: expires })
    .onConflictDoUpdate({
      target: enquiryRateLimitsTable.ipHash,
      set: {
        count: sql`CASE WHEN ${stale} THEN 1 ELSE ${enquiryRateLimitsTable.count} + 1 END`,
        windowStart: sql`CASE WHEN ${stale} THEN ${now} ELSE ${enquiryRateLimitsTable.windowStart} END`,
        expiresAt: sql`CASE WHEN ${stale} THEN ${expires} ELSE ${enquiryRateLimitsTable.expiresAt} END`,
      },
    })
    .returning({ count: enquiryRateLimitsTable.count });

  // Opportunistic cleanup of expired windows (fire-and-forget).
  void db
    .delete(enquiryRateLimitsTable)
    .where(sql`${enquiryRateLimitsTable.expiresAt} < ${now}`)
    .catch(() => undefined);

  const count = row?.count ?? 1;
  return { allowed: count <= limit, remaining: Math.max(0, limit - count) };
}

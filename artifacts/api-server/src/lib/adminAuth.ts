import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Bearer-token authorization for every /api/admin route.
 *
 * The token is provided through the ADMIN_TOKEN environment variable (never
 * committed, never sent to the browser except by the owner entering it in the
 * admin UI). Comparison is hash-based + timing-safe, and failed attempts are
 * rate limited per address.
 */

const MAX_ATTEMPTS_PER_MINUTE = 15;
const attempts = new Map<string, { count: number; resetAt: number }>();

export function adminTokenConfigured(): boolean {
  const token = process.env.ADMIN_TOKEN;
  return typeof token === "string" && token.length >= 16;
}

function clientKey(req: Request): string {
  return (req.ip ?? "unknown").slice(0, 64);
}

function attemptAllowed(key: string, now: number): boolean {
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + 60_000 });
    if (attempts.size > 500) {
      for (const [k, v] of attempts) if (v.resetAt < now) attempts.delete(k);
    }
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_ATTEMPTS_PER_MINUTE;
}

export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!adminTokenConfigured()) {
    res.status(503).json({
      ok: false,
      error:
        "Admin access is not configured on this deployment. Set the ADMIN_TOKEN environment variable (16+ characters) to enable it.",
    });
    return;
  }

  const now = Date.now();
  if (!attemptAllowed(clientKey(req), now)) {
    res
      .status(429)
      .json({ ok: false, error: "Too many attempts. Try again shortly." });
    return;
  }

  const header = req.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ")
    ? header.slice("Bearer ".length).trim()
    : "";

  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(process.env.ADMIN_TOKEN ?? "").digest();

  if (presented.length === 0 || !timingSafeEqual(a, b)) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  // Private enquiry data must never be cached.
  res.setHeader("Cache-Control", "no-store");
  next();
}

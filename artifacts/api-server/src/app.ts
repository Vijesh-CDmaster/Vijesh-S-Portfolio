import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { existsSync } from "node:fs";
import path from "node:path";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

// Behind the Replit/platform proxy: trust one hop so req.ip (rate limiting)
// reflects the real client instead of the proxy.
app.set("trust proxy", 1);

app.use(pinoHttp({
  logger,
  serializers: {
    req(req) {
      return {
        id: req.id,
        method: req.method,
        url: req.url?.split("?")[0],
      };
    },
    res(res) {
      return {
        statusCode: res.statusCode,
      };
    },
  },
}));
app.use(cors());
// Enquiry payloads are small JSON; cap them so oversized bodies are rejected
// before validation runs.
app.use(express.json({ limit: "64kb" }));
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// Unknown API paths must answer JSON, never the SPA fallback.
app.use("/api", (_req: Request, res: Response) => {
  res.status(404).json({ ok: false, error: "Not found" });
});

// Serve the built frontend from the same app when a build exists, so the
// deployed instance hosts UI + API together (deep links like /admin included).
const frontendCandidates = [
  process.env.FRONTEND_DIR,
  path.resolve(process.cwd(), "../vijesh-portfolio/dist/public"),
  path.resolve(process.cwd(), "artifacts/vijesh-portfolio/dist/public"),
  path.resolve(process.cwd(), "dist/public"),
].filter((dir): dir is string => Boolean(dir));
const frontendDir = frontendCandidates.find((dir) =>
  existsSync(path.join(dir, "index.html")),
);
if (frontendDir) {
  logger.info({ frontendDir }, "Serving built frontend");
  app.use(express.static(frontendDir));
  app.get(/^(?!\/api\/).*$/, (_req: Request, res: Response) => {
    res.sendFile(path.join(frontendDir, "index.html"));
  });
} else {
  logger.info("No built frontend found — API-only mode");
}

// Central error handler: sanitized JSON, never internal details (spec §3/§5).
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "Unhandled request error");
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  res
    .status(Number.isFinite(status) && status >= 400 && status < 600 ? status : 500)
    .json({
      ok: false,
      error:
        "Something went wrong on the server. Please try again, or email me directly.",
    });
});

export default app;

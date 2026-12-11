import express from "express";
import { createApiRouter } from "./routes/api.js";

export function createApp(dependencies) {
  const app = express();
  // 10 MB: a CRISIL ranking JSON upload (POST /api/ratings/crisil/import) is a few hundred KB.
  app.use(express.json({ limit: "10mb" }));
  app.use("/api", createApiRouter(dependencies));
  app.use((error, _request, response, _next) => {
    const message = error.message ?? "";
    const status = message.startsWith("A scrape job is already running") ||
        message.startsWith("A CRISIL fetch is already running")
      ? 409
      : message.startsWith("Pagination") || message.startsWith("Unknown dry-run category") ||
          message.startsWith("Unknown fundamentals section") || message.startsWith("Invalid CRISIL") ||
          message.startsWith("No CRISIL rankings found") || message.startsWith("CRISIL import needs") ||
          message.startsWith("Unknown leaderboard sort")
        ? 400
        : 500;
    response.status(status).json({ error: message });
  });
  return app;
}

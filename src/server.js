import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrapeDashboardData } from "./scraper.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";
const cacheTtlMs = Number(process.env.CACHE_TTL_MS || 1000 * 60 * 15);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "..", "public");

const cache = {
  payload: null,
  fetchedAt: 0,
  inFlight: null
};

function isFresh() {
  return cache.payload && Date.now() - cache.fetchedAt < cacheTtlMs;
}

async function loadData({ force = false } = {}) {
  if (!force && isFresh()) {
    return {
      source: "cache",
      payload: cache.payload
    };
  }

  if (cache.inFlight) {
    const payload = await cache.inFlight;
    return {
      source: "live",
      payload
    };
  }

  cache.inFlight = scrapeDashboardData()
    .then((payload) => {
      cache.payload = payload;
      cache.fetchedAt = Date.now();
      return payload;
    })
    .finally(() => {
      cache.inFlight = null;
    });

  const payload = await cache.inFlight;

  return {
    source: "live",
    payload
  };
}

app.use(express.json({ limit: "1mb" }));
app.use(express.static(publicDir));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get("/healthz", (_req, res) => {
  res.status(200).send("ok");
});

app.get("/api/dashboard-data", async (req, res) => {
  try {
    const force = req.query.refresh === "1" || req.query.refresh === "true";
    const { source, payload } = await loadData({ force });

    res.json({
      ok: true,
      source,
      cache_ttl_ms: cacheTtlMs,
      ...payload
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown scraper error";
    res.status(502).json({
      ok: false,
      error: "SCRAPE_FAILED",
      message
    });
  }
});

app.post("/api/dashboard-data/refresh", async (_req, res) => {
  try {
    const { payload } = await loadData({ force: true });
    res.json({ ok: true, ...payload });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown scraper error";
    res.status(502).json({ ok: false, error: "SCRAPE_FAILED", message });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(port, host, () => {
  // eslint-disable-next-line no-console
  console.log(`Marinair freight dashboard listening on http://${host}:${port}`);
});

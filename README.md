# Marinair Global Freight Intelligence Dashboard

Live freight strategy web app for Marinair Cargo Services with manual refresh and open-time refresh behavior.

## What this dashboard includes

- Top logistics headlines from the last 72 hours (port disruptions, geopolitics, carrier capacity, trade policy, air cargo)
- Freight index snapshot:
  - Ocean spot: FBX references
  - Ocean long-term proxy: XSI references
  - Air cargo: FAX references
  - Fuel: VLSFO bunker references
- Weekly trend snapshot by lane (Asia-Europe, Transpacific, Air, Fuel)
- Macro panel for major countries in Asia, Europe, and the Americas:
  - GDP growth
  - Exports/imports
  - Trade balance
- Industry flow signals for Pharma, Renewables, and Semiconductors
- Strategic action list for freight forwarding operations

## Refresh behavior

- `Refresh Live` button triggers a force refresh.
- Dashboard force-refreshes automatically on page load/open.
- Optional auto-refresh toggle (60s / 120s / 300s).

## Data sources used

- Google News RSS (query-driven logistics feed aggregation)
- Freightos Terminal pages (FBX/FAX references)
- Xeneta references and XSI references
- Ship & Bunker (VLSFO price references)
- World Bank Open Data API (GDP/trade indicators)

Some premium datasets (for example full Drewry WCI feed) are subscription-gated and surfaced as reference notes when exact values are not openly available.

## Run locally

```bash
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000)

## Environment variables

- `PORT` (default: `3000`)
- `HOST` (default: `0.0.0.0`)
- `CACHE_TTL_MS` (default: `900000`)
- `NEWS_WINDOW_HOURS` (default: `72`)
- `SCRAPER_TIMEOUT_MS` (default: `18000`)

## API

- `GET /api/dashboard-data` (cache-aware)
- `GET /api/dashboard-data?refresh=1` (force live pull)
- `POST /api/dashboard-data/refresh` (force live pull)
- `GET /api/health`
- `GET /healthz`

## Deploy on Render

- Keep `render.yaml` in repo root.
- Connect GitHub repo to Render as a Web Service.
- Build command: `npm install`
- Start command: `npm start`

Render will read `render.yaml` automatically.

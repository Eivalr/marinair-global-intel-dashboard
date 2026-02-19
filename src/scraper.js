import axios from "axios";
import * as cheerio from "cheerio";

const HTTP = axios.create({
  timeout: Number(process.env.SCRAPER_TIMEOUT_MS || 18000),
  headers: {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9"
  },
  maxRedirects: 5,
  validateStatus: (status) => status >= 200 && status < 400
});

const NEWS_WINDOW_HOURS = Number(process.env.NEWS_WINDOW_HOURS || 72);

const COUNTRY_LIST = [
  { iso3: "CHN", name: "China", region: "Asia" },
  { iso3: "IND", name: "India", region: "Asia" },
  { iso3: "JPN", name: "Japan", region: "Asia" },
  { iso3: "KOR", name: "South Korea", region: "Asia" },
  { iso3: "DEU", name: "Germany", region: "Europe" },
  { iso3: "NLD", name: "Netherlands", region: "Europe" },
  { iso3: "FRA", name: "France", region: "Europe" },
  { iso3: "GBR", name: "United Kingdom", region: "Europe" },
  { iso3: "USA", name: "United States", region: "Americas" },
  { iso3: "CAN", name: "Canada", region: "Americas" },
  { iso3: "MEX", name: "Mexico", region: "Americas" },
  { iso3: "BRA", name: "Brazil", region: "Americas" }
];

const COUNTRY_NAME_LOOKUP = new Map(
  COUNTRY_LIST.flatMap((country) => [
    [country.name.toLowerCase(), country.name],
    [country.name.replace(" ", "").toLowerCase(), country.name],
    [country.iso3.toLowerCase(), country.name]
  ])
    .concat([
      ["us", "United States"],
      ["usa", "United States"],
      ["u.s.", "United States"],
      ["uk", "United Kingdom"],
      ["uae", "United Arab Emirates"],
      ["united arab emirates", "United Arab Emirates"],
      ["vietnam", "Vietnam"],
      ["malaysia", "Malaysia"],
      ["taiwan", "Taiwan"]
    ])
);

const INDUSTRY_CONFIG = [
  {
    industry: "Pharma",
    query: "pharma exports api supply chain europe asia americas when:5d",
    fallbackFlow: "China/India -> EU/US (APIs and generics)"
  },
  {
    industry: "Renewables",
    query: "solar battery exports trade flow china europe americas when:5d",
    fallbackFlow: "China/SE Asia -> Europe/Americas (solar, storage, components)"
  },
  {
    industry: "Semiconductors",
    query: "semiconductor exports taiwan korea europe us supply chain when:5d",
    fallbackFlow: "Taiwan/South Korea -> US/EU (advanced chips), SE Asia assembly"
  }
];

const NEWS_QUERY_CONFIG = [
  {
    category: "port_disruption",
    query: "port congestion strike shipping europe asia middle east when:3d",
    suggestedAction: "Pre-alert customers on ETA risk and secure alternate gateway options.",
    impact: "Potential delay risk on gateway ports and inland legs."
  },
  {
    category: "geopolitics",
    query: "Red Sea Suez conflict maritime security shipping when:3d",
    suggestedAction: "Quote with contingency surcharges and communicate route-risk assumptions early.",
    impact: "Transit-time volatility and war-risk premium exposure likely."
  },
  {
    category: "carrier_capacity",
    query: "blank sailings GRI fuel surcharge ocean carriers when:3d",
    suggestedAction: "Shorten quote validity and secure backup carrier options on critical lanes.",
    impact: "Capacity tightening can trigger short-term rate spikes."
  },
  {
    category: "trade_policy",
    query: "ICS2 CBAM sanctions customs freight regulation when:3d",
    suggestedAction: "Run compliance checks against product codes and affected origins before booking.",
    impact: "Compliance complexity and customs friction may increase."
  },
  {
    category: "air_cargo",
    query: "air cargo rates capacity demand xeneta iata when:3d",
    suggestedAction: "Review modal-shift opportunities for urgent cargo and monitor chargeable-weight impacts.",
    impact: "Rate swings may influence sea-air split decisions."
  }
];

const DEFAULT_NEWS = [
  {
    title: "Insufficient live feed response",
    source: "System fallback",
    date: new Date().toISOString(),
    url: "",
    category: "system",
    summary: "Live logistics feeds were temporarily unavailable during this refresh.",
    relevance: "Dashboard keeps the last-known framework but needs another refresh for fresh headlines.",
    suggested_action: "Use the refresh button after 1-2 minutes to repull live sources.",
    risk_level: "medium",
    score: 1
  }
];

const FREIGHTOS_URLS = {
  fbxGlobal: "https://terminal.freightos.com/freightos-baltic-index-global-container-pricing-index/",
  fbx01: "https://terminal.freightos.com/fbx-01-china-to-north-america-west-coast/",
  fbx03: "https://terminal.freightos.com/fbx-03-china-to-north-america-east-coast/",
  fbx11: "https://terminal.freightos.com/fbx-11-china-to-north-europe/",
  faxGlobal: "https://terminal.freightos.com/fax-global-freightos-air-index/",
  faxChinaToNA: "https://terminal.freightos.com/fax-greater-china-asia-to-north-america/",
  faxEUToNA: "https://terminal.freightos.com/fax-europe-to-north-america/"
};

const XENETA_REFERENCES = [
  "https://www.xeneta.com/news",
  "https://www.compassft.com/indices/"
];

const BUNKER_WORLD_URL = "https://shipandbunker.com/prices";

function cleanText(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\u00A0\u2000-\u200B]/g, " ")
    .trim();
}

function toNumber(value) {
  if (value == null) return null;
  const normalized = String(value).replace(/,/g, "").replace(/\$/g, "").trim();
  if (!normalized) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function toIsoDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  return date.toISOString();
}

function trendFromChange(changePct) {
  if (!Number.isFinite(changePct)) {
    return { symbol: "➖", label: "flat", direction: "flat" };
  }

  if (changePct > 0.2) {
    return { symbol: "▲", label: "up", direction: "up" };
  }

  if (changePct < -0.2) {
    return { symbol: "▼", label: "down", direction: "down" };
  }

  return { symbol: "➖", label: "flat", direction: "flat" };
}

function scoreHeadline(text) {
  const hay = cleanText(text).toLowerCase();
  let score = 0;

  if (/red sea|suez|attack|missile|war-risk|conflict|security threat|sanction/i.test(hay)) score += 5;
  if (/strike|congestion|port delay|closure|shutdown|berth/i.test(hay)) score += 4;
  if (/blank sailing|gri|general rate increase|surcharge|capacity cut/i.test(hay)) score += 4;
  if (/cbam|ics2|customs|tariff|trade policy|compliance|export controls/i.test(hay)) score += 4;
  if (/air cargo|freight index|xeneta|drewry|freightos|fbx/i.test(hay)) score += 3;

  return Math.max(1, score);
}

function classifyCategory(text, fallback) {
  const hay = cleanText(text).toLowerCase();
  if (/red sea|suez|attack|war-risk|missile|iran|yemen|gulf/i.test(hay)) return "geopolitics";
  if (/strike|congestion|port|berth|closure|terminal/i.test(hay)) return "port_disruption";
  if (/blank sailing|gri|capacity|surcharge|carrier/i.test(hay)) return "carrier_capacity";
  if (/cbam|ics2|sanction|tariff|customs|regulation|policy/i.test(hay)) return "trade_policy";
  if (/air cargo|iata|fax|aviation|air freight/i.test(hay)) return "air_cargo";
  return fallback || "logistics_update";
}

function determineRiskLevel(text) {
  const hay = cleanText(text).toLowerCase();
  if (/attack|war|closure|critical|shutdown|sanction/i.test(hay)) return "high";
  if (/congestion|blank sailing|delay|gri|surcharge/i.test(hay)) return "medium";
  return "low";
}

function summarize(text, limit = 180) {
  const body = cleanText(text);
  if (!body) return "No summary text available from source snippet.";
  if (body.length <= limit) return body;

  const cut = body.slice(0, limit);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace < 80) return `${cut}...`;
  return `${cut.slice(0, lastSpace)}...`;
}

function sourceFromUrl(url) {
  if (!url) return "Unknown source";
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, "");
    return hostname;
  } catch {
    return "Unknown source";
  }
}

function googleNewsRssUrl(query) {
  const q = encodeURIComponent(query);
  return `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`;
}

function extractDescriptionText(rawHtml) {
  if (!rawHtml) return "";
  const $ = cheerio.load(`<div>${rawHtml}</div>`);
  return cleanText($.text());
}

function recencyScore(isoDate) {
  if (!isoDate) return 0;
  const published = new Date(isoDate);
  if (Number.isNaN(published.valueOf())) return 0;
  const hours = (Date.now() - published.valueOf()) / 3_600_000;
  if (hours <= 6) return 4;
  if (hours <= 24) return 3;
  if (hours <= 48) return 2;
  if (hours <= NEWS_WINDOW_HOURS) return 1;
  return 0;
}

function withinWindow(isoDate, windowHours) {
  if (!isoDate) return false;
  const published = new Date(isoDate);
  if (Number.isNaN(published.valueOf())) return false;
  return Date.now() - published.valueOf() <= windowHours * 3_600_000;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch {
        results[idx] = null;
      }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.max(1, limit); i += 1) {
    workers.push(runWorker());
  }

  await Promise.all(workers);
  return results;
}

async function fetchHtml(url) {
  const response = await HTTP.get(url);
  return response.data;
}

async function fetchJson(url) {
  const response = await HTTP.get(url, {
    headers: {
      Accept: "application/json"
    }
  });
  return response.data;
}

function parseGoogleNewsFeed(xml, config) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const stories = [];

  $("item").each((_, node) => {
    const item = $(node);
    const title = cleanText(item.find("title").first().text());
    const link = cleanText(item.find("link").first().text());
    const pubDateRaw = cleanText(item.find("pubDate").first().text());
    const pubDateIso = toIsoDateTime(pubDateRaw);
    const sourceTag = cleanText(item.find("source").first().text());
    const description = extractDescriptionText(item.find("description").first().text());

    if (!title || !link) return;

    const combined = `${title} ${description}`;
    const category = classifyCategory(combined, config.category);
    const score = scoreHeadline(combined) + recencyScore(pubDateIso);

    stories.push({
      title,
      source: sourceTag || sourceFromUrl(link),
      date: pubDateIso || new Date().toISOString(),
      url: link,
      category,
      summary: summarize(description || title),
      relevance: config.impact,
      suggested_action: config.suggestedAction,
      risk_level: determineRiskLevel(combined),
      score
    });
  });

  return stories;
}

function dedupeNews(items) {
  const map = new Map();

  for (const item of items) {
    if (!item || !item.title) continue;
    const key = `${item.title.toLowerCase()}|${item.url}`;
    const existing = map.get(key);

    if (!existing || (existing.score || 0) < (item.score || 0)) {
      map.set(key, item);
    }
  }

  return Array.from(map.values());
}

async function fetchTopNews(errors) {
  const all = await mapLimit(NEWS_QUERY_CONFIG, 3, async (config) => {
    const rssUrl = googleNewsRssUrl(config.query);

    try {
      const xml = await fetchHtml(rssUrl);
      return parseGoogleNewsFeed(xml, config);
    } catch (error) {
      errors.push({
        component: "news_feed",
        source: config.category,
        message: error instanceof Error ? error.message : "Unknown feed error"
      });
      return [];
    }
  });

  const deduped = dedupeNews(all.flat())
    .filter((story) => withinWindow(story.date, NEWS_WINDOW_HOURS))
    .sort((a, b) => (b.score || 0) - (a.score || 0));

  if (!deduped.length) {
    return [
      ...DEFAULT_NEWS,
      ...Array.from({ length: 4 }, (_, index) => ({
        title: `Live source gap ${index + 1}`,
        source: "System fallback",
        date: new Date().toISOString(),
        url: "",
        category: "system",
        summary: "No additional recent headline from configured feeds in this refresh.",
        relevance: "Refresh again to repopulate a full 5-item operational view.",
        suggested_action: "Use manual refresh before customer calls for the freshest feed.",
        risk_level: "low",
        score: 1
      }))
    ];
  }

  if (deduped.length >= 5) return deduped.slice(0, 10);

  const padded = [...deduped];
  while (padded.length < 5) {
    padded.push({
      title: `Headline slot pending (${padded.length + 1}/5)`,
      source: "System fallback",
      date: new Date().toISOString(),
      url: "",
      category: "system",
      summary: "Feed returned fewer than 5 qualifying stories in the 72-hour window.",
      relevance: "Monitor manually and refresh later for additional items.",
      suggested_action: "Keep contingency checks active until more headlines populate.",
      risk_level: "low",
      score: 1
    });
  }

  return padded;
}

function extractMetricSlice(text, marker) {
  const idx = text.toLowerCase().indexOf(marker.toLowerCase());
  if (idx < 0) return "";
  return text.slice(Math.max(0, idx - 80), idx + 260);
}

function parseValueAndChangeFromSlice(slice) {
  const valueMatch = slice.match(/\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  const pctMatch = slice.match(/(up|down)?\s*([+-]?\d+(?:\.\d+)?)\s*%/i);

  const value = valueMatch ? toNumber(valueMatch[1]) : null;
  let changePct = pctMatch ? toNumber(pctMatch[2]) : null;

  if (pctMatch && /down/i.test(pctMatch[1] || "")) {
    changePct = Number.isFinite(changePct) ? -Math.abs(changePct) : changePct;
  }

  if (pctMatch && /up/i.test(pctMatch[1] || "")) {
    changePct = Number.isFinite(changePct) ? Math.abs(changePct) : changePct;
  }

  return { value, changePct };
}

function parseCurrentMetricFromFreightos(html, marker) {
  const text = cleanText(cheerio.load(html)("body").text());
  const slice = extractMetricSlice(text, marker);
  if (!slice) return { value: null, changePct: null };
  return parseValueAndChangeFromSlice(slice);
}

function parseFbxTableSignals(html) {
  const text = cleanText(cheerio.load(html)("body").text());
  const rates = [];
  const regex = /\b(FBX\d{2})\s*-\s*\$([0-9][0-9,]*(?:\.[0-9]+)?)\s*([+-]?\d+(?:\.\d+)?)%/gi;
  let match = regex.exec(text);

  while (match) {
    const code = match[1];
    const value = toNumber(match[2]);
    const changePct = toNumber(match[3]);

    rates.push({
      code,
      value,
      change_pct: changePct,
      trend: trendFromChange(changePct),
      source: "Freightos Terminal",
      url: FREIGHTOS_URLS.fbxGlobal
    });

    match = regex.exec(text);
  }

  return rates;
}

async function fetchFreightIndices(errors) {
  const oceanSpot = [];
  const airCargo = [];
  const oceanLongTerm = [];
  const fuel = [];

  try {
    const globalHtml = await fetchHtml(FREIGHTOS_URLS.fbxGlobal);
    const globalMetric = parseCurrentMetricFromFreightos(globalHtml, "Current FBX");

    oceanSpot.push({
      lane: "FBX Global",
      value: globalMetric.value,
      unit: "USD/FEU",
      change_pct: globalMetric.changePct,
      trend: trendFromChange(globalMetric.changePct),
      source: "Freightos Terminal",
      url: FREIGHTOS_URLS.fbxGlobal
    });

    const laneRates = parseFbxTableSignals(globalHtml)
      .filter((x) => ["FBX01", "FBX03", "FBX11", "FBX13"].includes(x.code))
      .slice(0, 4)
      .map((x) => ({
        lane: x.code,
        value: x.value,
        unit: "USD/FEU",
        change_pct: x.change_pct,
        trend: x.trend,
        source: x.source,
        url: x.url
      }));

    oceanSpot.push(...laneRates);
  } catch (error) {
    errors.push({
      component: "freight_index",
      source: "FBX",
      message: error instanceof Error ? error.message : "Failed to parse FBX"
    });
  }

  try {
    const [faxGlobalHtml, faxChinaToNAHtml, faxEUToNAHtml] = await Promise.all([
      fetchHtml(FREIGHTOS_URLS.faxGlobal),
      fetchHtml(FREIGHTOS_URLS.faxChinaToNA),
      fetchHtml(FREIGHTOS_URLS.faxEUToNA)
    ]);

    const global = parseCurrentMetricFromFreightos(faxGlobalHtml, "Current FAX");
    const cnNa = parseCurrentMetricFromFreightos(faxChinaToNAHtml, "Current FAX");
    const euNa = parseCurrentMetricFromFreightos(faxEUToNAHtml, "Current FAX");

    airCargo.push(
      {
        lane: "FAX Global",
        value: global.value,
        unit: "USD/kg",
        change_pct: global.changePct,
        trend: trendFromChange(global.changePct),
        source: "Freightos Terminal",
        url: FREIGHTOS_URLS.faxGlobal
      },
      {
        lane: "Greater China -> North America",
        value: cnNa.value,
        unit: "USD/kg",
        change_pct: cnNa.changePct,
        trend: trendFromChange(cnNa.changePct),
        source: "Freightos Terminal",
        url: FREIGHTOS_URLS.faxChinaToNA
      },
      {
        lane: "Europe -> North America",
        value: euNa.value,
        unit: "USD/kg",
        change_pct: euNa.changePct,
        trend: trendFromChange(euNa.changePct),
        source: "Freightos Terminal",
        url: FREIGHTOS_URLS.faxEUToNA
      }
    );
  } catch (error) {
    errors.push({
      component: "freight_index",
      source: "FAX",
      message: error instanceof Error ? error.message : "Failed to parse FAX"
    });
  }

  try {
    const compassHtml = await fetchHtml(XENETA_REFERENCES[1]);
    const text = cleanText(cheerio.load(compassHtml)("body").text());

    const xsiRegexes = [
      { code: "XSI-C", label: "XSI-C (Ocean Contracts)", bucket: "ocean" },
      { code: "XSI-AIR", label: "XSI-AIR (Air Contracts)", bucket: "air" }
    ];

    for (const item of xsiRegexes) {
      const regex = new RegExp(`${item.code}[^]*?Last Value\\s+([0-9]+(?:\\.[0-9]+)?)`, "i");
      const match = text.match(regex);
      const value = match ? toNumber(match[1]) : null;

      if (Number.isFinite(value)) {
        const metric = {
          lane: item.label,
          value,
          unit: "index points",
          change_pct: null,
          trend: trendFromChange(null),
          source: "Compass Financial Technologies",
          url: XENETA_REFERENCES[1]
        };

        if (item.bucket === "ocean") {
          oceanLongTerm.push(metric);
        } else {
          airCargo.push(metric);
        }
      }
    }
  } catch (error) {
    errors.push({
      component: "freight_index",
      source: "XSI",
      message: error instanceof Error ? error.message : "Failed to parse XSI"
    });
  }

  try {
    const bunkerHtml = await fetchHtml(BUNKER_WORLD_URL);
    const text = cleanText(cheerio.load(bunkerHtml)("body").text())
      .replace(/\s+\|\s+/g, "|")
      .replace(/\s+\n/g, "\n");

    const ports = ["Singapore", "Rotterdam", "Houston", "Fujairah", "Hong Kong", "Global Average Bunker Price"];

    for (const port of ports) {
      const regex = new RegExp(`${port}\\s*\\|\\s*([0-9]+(?:\\.[0-9]+)?)\\s*\\|\\s*([+-]?[0-9]+(?:\\.[0-9]+)?)`, "i");
      const match = text.match(regex);

      if (!match) continue;

      const value = toNumber(match[1]);
      const delta = toNumber(match[2]);

      fuel.push({
        lane: port,
        value,
        unit: "USD/mt VLSFO",
        change_pct: Number.isFinite(value) && Number.isFinite(delta) && value !== 0
          ? (delta / value) * 100
          : null,
        raw_change: delta,
        trend: trendFromChange(delta),
        source: "Ship & Bunker",
        url: BUNKER_WORLD_URL
      });
    }
  } catch (error) {
    errors.push({
      component: "freight_index",
      source: "VLSFO",
      message: error instanceof Error ? error.message : "Failed to parse bunker values"
    });
  }

  return {
    ocean_spot: oceanSpot.filter((item) => Number.isFinite(item.value)),
    ocean_long_term: oceanLongTerm,
    air_cargo: airCargo.filter((item) => Number.isFinite(item.value)),
    fuel: fuel.filter((item) => Number.isFinite(item.value)),
    references: {
      fbx: FREIGHTOS_URLS.fbxGlobal,
      fax: FREIGHTOS_URLS.faxGlobal,
      xeneta_updates: XENETA_REFERENCES[0],
      drewry_note: "Drewry WCI full feed is subscription-gated; monitor official releases for exact values."
    }
  };
}

function pickLatestByCountry(rows, countries) {
  const grouped = new Map();

  for (const row of rows || []) {
    if (!row || !row.countryiso3code) continue;

    const key = row.countryiso3code;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }

  const results = [];
  for (const country of countries) {
    const series = (grouped.get(country.iso3) || [])
      .filter((row) => row.value != null)
      .sort((a, b) => Number(b.date) - Number(a.date));

    const latest = series[0] || null;
    const previous = series[1] || null;

    results.push({
      ...country,
      year: latest?.date || null,
      value: latest?.value ?? null,
      previous: previous?.value ?? null
    });
  }

  return results;
}

async function fetchWorldBankIndicator(indicator, errors) {
  const countries = COUNTRY_LIST.map((country) => country.iso3).join(";");
  const url = `https://api.worldbank.org/v2/country/${countries}/indicator/${indicator}?format=json&per_page=800`;

  try {
    const payload = await fetchJson(url);
    if (!Array.isArray(payload) || payload.length < 2 || !Array.isArray(payload[1])) return [];
    return payload[1];
  } catch (error) {
    errors.push({
      component: "macro",
      source: indicator,
      message: error instanceof Error ? error.message : "World Bank indicator failed"
    });
    return [];
  }
}

function formatBillions(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round((value / 1_000_000_000) * 10) / 10;
}

function buildTradeCorridors(gdpRows, exportRows, importRows) {
  const byCountry = new Map();

  for (const country of COUNTRY_LIST) {
    const gdp = gdpRows.find((row) => row.iso3 === country.iso3);
    const exp = exportRows.find((row) => row.iso3 === country.iso3);
    const imp = importRows.find((row) => row.iso3 === country.iso3);

    byCountry.set(country.name, {
      country: country.name,
      region: country.region,
      gdp_growth_pct: Number.isFinite(gdp?.value) ? Number(gdp.value.toFixed(2)) : null,
      gdp_year: gdp?.year || null,
      exports_usd_bn: formatBillions(exp?.value),
      imports_usd_bn: formatBillions(imp?.value),
      trade_balance_usd_bn: Number.isFinite(exp?.value) && Number.isFinite(imp?.value)
        ? formatBillions(exp.value - imp.value)
        : null
    });
  }

  const records = Array.from(byCountry.values());

  const topAsiaExporter = records
    .filter((row) => row.region === "Asia" && Number.isFinite(row.exports_usd_bn))
    .sort((a, b) => (b.exports_usd_bn || 0) - (a.exports_usd_bn || 0))[0];

  const topEuropeExporter = records
    .filter((row) => row.region === "Europe" && Number.isFinite(row.exports_usd_bn))
    .sort((a, b) => (b.exports_usd_bn || 0) - (a.exports_usd_bn || 0))[0];

  const topAmericasExporter = records
    .filter((row) => row.region === "Americas" && Number.isFinite(row.exports_usd_bn))
    .sort((a, b) => (b.exports_usd_bn || 0) - (a.exports_usd_bn || 0))[0];

  const corridors = [
    {
      origin: topAsiaExporter?.country || "Asia",
      destination: "Europe",
      focus: "Manufacturing, electronics, automotive components",
      signal: `${topAsiaExporter?.country || "Asia"} remains the strongest export driver in Asia (latest merchandise export value).`
    },
    {
      origin: topEuropeExporter?.country || "Europe",
      destination: "Americas",
      focus: "Pharma, machinery, chemicals",
      signal: `${topEuropeExporter?.country || "Europe"} supports transatlantic replenishment and high-value cargo demand.`
    },
    {
      origin: topAmericasExporter?.country || "Americas",
      destination: "Asia",
      focus: "Energy, agribulk, industrial inputs",
      signal: `${topAmericasExporter?.country || "Americas"} continues to anchor westbound commodity and energy flows.`
    }
  ];

  return {
    countries: records,
    corridors
  };
}

function inferCountries(text) {
  const hay = ` ${cleanText(text).toLowerCase()} `;
  const matches = [];

  for (const [needle, canonical] of COUNTRY_NAME_LOOKUP.entries()) {
    if (!needle || needle.length < 2) continue;
    if (!hay.includes(` ${needle} `)) continue;
    matches.push(canonical);
  }

  return Array.from(new Set(matches));
}

function momentumFromHeadline(text) {
  const hay = cleanText(text).toLowerCase();
  if (/surge|rise|record|expand|boost|up|increase|growth/i.test(hay)) return "up";
  if (/drop|fall|decline|slump|down|cut|soft/i.test(hay)) return "down";
  return "flat";
}

async function fetchIndustrySignals(errors) {
  const cards = await mapLimit(INDUSTRY_CONFIG, 2, async (config) => {
    const rssUrl = googleNewsRssUrl(config.query);

    try {
      const xml = await fetchHtml(rssUrl);
      const items = parseGoogleNewsFeed(xml, {
        category: "industry",
        suggestedAction: "Validate client pipeline for lane-specific demand swings.",
        impact: "Could shift lane demand and urgency mix."
      })
        .filter((item) => withinWindow(item.date, 5 * 24))
        .slice(0, 3);

      const lead = items[0] || null;
      const countries = inferCountries(`${lead?.title || ""} ${lead?.summary || ""}`);
      const flow = countries.length >= 2
        ? `${countries[0]} -> ${countries[1]}`
        : config.fallbackFlow;

      const momentum = momentumFromHeadline(`${lead?.title || ""} ${lead?.summary || ""}`);

      return {
        industry: config.industry,
        momentum,
        growth_signal: lead
          ? summarize(`${lead.title}. ${lead.summary}`, 160)
          : "No fresh headline in the selected 5-day window.",
        primary_flow: flow,
        support_headline: lead
          ? {
            title: lead.title,
            source: lead.source,
            date: lead.date,
            url: lead.url
          }
          : null
      };
    } catch (error) {
      errors.push({
        component: "industry",
        source: config.industry,
        message: error instanceof Error ? error.message : "Industry feed failed"
      });

      return {
        industry: config.industry,
        momentum: "flat",
        growth_signal: "Live industry feed unavailable for this refresh.",
        primary_flow: config.fallbackFlow,
        support_headline: null
      };
    }
  });

  return cards.filter(Boolean);
}

function aggregateCategoryCounts(news) {
  const counts = {
    port_disruption: 0,
    geopolitics: 0,
    carrier_capacity: 0,
    trade_policy: 0,
    air_cargo: 0,
    logistics_update: 0
  };

  for (const item of news) {
    if (!item?.category) continue;
    if (!(item.category in counts)) {
      counts.logistics_update += 1;
      continue;
    }
    counts[item.category] += 1;
  }

  return counts;
}

function average(values) {
  const filtered = values.filter((x) => Number.isFinite(x));
  if (!filtered.length) return null;
  return filtered.reduce((sum, x) => sum + x, 0) / filtered.length;
}

function buildTrendSnapshot(indices, news) {
  const counts = aggregateCategoryCounts(news);

  const fbx01 = indices.ocean_spot.find((x) => x.lane === "FBX01")?.change_pct;
  const fbx03 = indices.ocean_spot.find((x) => x.lane === "FBX03")?.change_pct;
  const fbx11 = indices.ocean_spot.find((x) => x.lane === "FBX11")?.change_pct;
  const faxGlobal = indices.air_cargo.find((x) => x.lane === "FAX Global")?.change_pct;
  const bunkerChange = average(indices.fuel.map((x) => x.change_pct));

  const transpacific = average([fbx01, fbx03]);
  const asiaEurope = Number.isFinite(fbx11) ? fbx11 : average(indices.ocean_spot.map((x) => x.change_pct));

  const trendRows = [
    {
      lane: "Asia-Europe Ocean",
      trend: trendFromChange(asiaEurope),
      change_pct: Number.isFinite(asiaEurope) ? Number(asiaEurope.toFixed(2)) : null,
      drivers: [
        `${counts.port_disruption} recent port disruption headline(s)`,
        `${counts.geopolitics} geopolitics headline(s) in 72h window`
      ]
    },
    {
      lane: "Transpacific Ocean",
      trend: trendFromChange(transpacific),
      change_pct: Number.isFinite(transpacific) ? Number(transpacific.toFixed(2)) : null,
      drivers: [
        `${counts.carrier_capacity} capacity / blank sailing headline(s)`,
        `${counts.trade_policy} policy and customs headline(s)`
      ]
    },
    {
      lane: "Global Air Cargo",
      trend: trendFromChange(faxGlobal),
      change_pct: Number.isFinite(faxGlobal) ? Number(faxGlobal.toFixed(2)) : null,
      drivers: [
        `${counts.air_cargo} dedicated air-cargo headline(s)`,
        "Watch e-commerce and modal-shift pressure on major hubs"
      ]
    },
    {
      lane: "Fuel / Bunker",
      trend: trendFromChange(bunkerChange),
      change_pct: Number.isFinite(bunkerChange) ? Number(bunkerChange.toFixed(2)) : null,
      drivers: [
        "VLSFO benchmark ports (Singapore/Rotterdam/Fujairah/Hong Kong)",
        "Fuel direction impacts bunker adjustment factors"
      ]
    }
  ];

  return trendRows;
}

function buildStrategicTakeaways(news, indices, trends) {
  const takeaways = [];
  const hasHighRisk = news.some((item) => item.risk_level === "high");
  const policyCount = news.filter((item) => item.category === "trade_policy").length;
  const portCount = news.filter((item) => item.category === "port_disruption").length;

  const transpacific = trends.find((row) => row.lane === "Transpacific Ocean");
  const asiaEurope = trends.find((row) => row.lane === "Asia-Europe Ocean");
  const airGlobal = trends.find((row) => row.lane === "Global Air Cargo");

  if (hasHighRisk) {
    takeaways.push("Maintain contingency routing for conflict-exposed corridors and include explicit risk clauses in quotations.");
  }

  if (portCount > 0) {
    takeaways.push("Share proactive ETA advisories with clients on congested gateways and pre-book alternate inland options.");
  }

  if (policyCount > 0) {
    takeaways.push("Revalidate customs documentation for sanction-sensitive and CBAM/ICS2-affected shipments before departure.");
  }

  if (Number.isFinite(transpacific?.change_pct) || Number.isFinite(asiaEurope?.change_pct)) {
    takeaways.push("Use shorter quote validity windows on volatile ocean lanes and hold at least one backup carrier per lane.");
  }

  if (Number.isFinite(airGlobal?.change_pct) || indices.air_cargo.length > 0) {
    takeaways.push("Keep sea-air conversion options ready for urgent SKUs and monitor rate deltas on Asia-EU and Asia-US corridors.");
  }

  if (!takeaways.length) {
    takeaways.push("Refresh feed again shortly; no strong actionable signal surfaced from the latest live pull.");
  }

  return takeaways.slice(0, 6);
}

function buildRiskFlags(news) {
  const high = news.filter((item) => item.risk_level === "high").length;
  const medium = news.filter((item) => item.risk_level === "medium").length;

  return {
    high,
    medium,
    advisory: high > 0
      ? "High-risk events detected in latest 72h feed."
      : "No high-risk headline cluster detected; continue normal monitoring cadence."
  };
}

function latestDate(items) {
  const times = items
    .map((item) => new Date(item.date).valueOf())
    .filter((value) => Number.isFinite(value));

  if (!times.length) return null;
  return new Date(Math.max(...times)).toISOString();
}

export async function scrapeDashboardData() {
  const errors = [];

  const [newsItems, indices, industryCards, gdpRaw, exportRaw, importRaw] = await Promise.all([
    fetchTopNews(errors),
    fetchFreightIndices(errors),
    fetchIndustrySignals(errors),
    fetchWorldBankIndicator("NY.GDP.MKTP.KD.ZG", errors),
    fetchWorldBankIndicator("TX.VAL.MRCH.CD.WT", errors),
    fetchWorldBankIndicator("TM.VAL.MRCH.CD.WT", errors)
  ]);

  const gdpRows = pickLatestByCountry(gdpRaw, COUNTRY_LIST);
  const exportRows = pickLatestByCountry(exportRaw, COUNTRY_LIST);
  const importRows = pickLatestByCountry(importRaw, COUNTRY_LIST);

  const macro = buildTradeCorridors(gdpRows, exportRows, importRows);
  const trends = buildTrendSnapshot(indices, newsItems);
  const takeaways = buildStrategicTakeaways(newsItems, indices, trends);
  const riskFlags = buildRiskFlags(newsItems);

  return {
    updated_at: new Date().toISOString(),
    news_window_hours: NEWS_WINDOW_HOURS,
    freshness: {
      latest_news_at: latestDate(newsItems),
      generated_at: new Date().toISOString()
    },
    dashboard: {
      global_news: newsItems.slice(0, 5),
      freight_indices: indices,
      trend_snapshot: trends,
      macro: {
        gdp_growth: macro.countries,
        trade_corridors: macro.corridors,
        industry_flows: industryCards
      },
      strategic_takeaways: takeaways,
      risk_flags: riskFlags
    },
    sources: {
      news: ["Google News RSS (logistics keyword feeds)"],
      indices: {
        fbx: FREIGHTOS_URLS.fbxGlobal,
        fax: FREIGHTOS_URLS.faxGlobal,
        xeneta: XENETA_REFERENCES[0],
        xsi: XENETA_REFERENCES[1],
        bunker: BUNKER_WORLD_URL
      },
      macro: "World Bank Open Data API"
    },
    diagnostics: {
      partial_failures: errors,
      partial_failure_count: errors.length,
      fallback_mode: newsItems[0]?.source === "System fallback"
    }
  };
}

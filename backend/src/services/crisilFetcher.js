/**
 * Fetch CRISIL Mutual Fund Rankings from the JSON endpoint behind CRISIL's
 * ranking page (an undocumented AEM servlet, `…/mf_rating.mfRating.json`).
 *
 * Expected response (the format every URL and uploaded file must follow):
 *
 *   { "docs": [ { "displayName", "schemeName", "planName", "categoryName",
 *                 "fundName", "crisilCprRanking", "cprDate", … } ],
 *     "numFound": 306 }
 *
 * The endpoint can change without notice, so failures are classified:
 *   - url_changed     404/410, or the response isn't JSON (e.g. an HTML page)
 *   - blocked         401/403/451: CRISIL refused the request
 *   - format_changed  JSON, but not the shape above
 *   - unavailable     network error, timeout, 429 or 5xx (usually temporary)
 */
export const FETCH_ERROR_KINDS = Object.freeze(["url_changed", "blocked", "format_changed", "unavailable"]);

export class CrisilFetchError extends Error {
  constructor(kind, message, { status = null } = {}) {
    super(message);
    this.name = "CrisilFetchError";
    this.kind = kind;
    this.status = status;
  }
}

const PLAN_LABELS = { direct: "Direct Plan", regular: "Regular" };

/** Throws CrisilFetchError("format_changed") unless `payload` has the expected shape. */
export function validateCrisilPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new CrisilFetchError("format_changed", "Expected a JSON object with a \"docs\" array");
  }
  if (!Array.isArray(payload.docs)) {
    throw new CrisilFetchError("format_changed", "The response has no \"docs\" array");
  }
  if (payload.numFound !== undefined && !Number.isFinite(Number(payload.numFound))) {
    throw new CrisilFetchError("format_changed", "\"numFound\" is not a number");
  }
  const bad = payload.docs.findIndex((doc) =>
    !doc || typeof doc !== "object" ||
    !(doc.displayName || doc.schemeName) ||
    doc.crisilCprRanking === undefined ||
    !doc.planName
  );
  if (bad >= 0) {
    throw new CrisilFetchError(
      "format_changed",
      `docs[${bad}] lacks displayName/schemeName, crisilCprRanking or planName`
    );
  }
  return payload;
}

/** Check a user-supplied URL before using it. Throws a plain Error (→ 400). */
export function checkCrisilUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? "").trim());
  } catch {
    throw new Error("Invalid CRISIL URL: not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Invalid CRISIL URL: must start with https://");
  }
  return url.toString();
}

/**
 * Page through the endpoint for one asset class and plan.
 * Returns { docs, numFound, pages }. Query parameters in `url` are kept,
 * except invType / planName / start / limit, which this sets.
 */
export async function fetchCrisilRankings({
  url,
  plan = "direct",
  invType = "Equity",
  pageSize = 50,
  maxPages = 40,
  timeoutMs = 20000,
  fetchImpl = globalThis.fetch
}) {
  const planLabel = PLAN_LABELS[plan] ?? plan;
  const docs = [];
  const seen = new Set();
  let numFound = null;
  let pages = 0;

  while (pages < maxPages) {
    const pageUrl = new URL(url);
    for (const key of ["categoryName", "displayName", "fundName"]) {
      if (!pageUrl.searchParams.has(key)) pageUrl.searchParams.set(key, "");
    }
    pageUrl.searchParams.set("invType", invType);
    pageUrl.searchParams.set("planName", planLabel);
    pageUrl.searchParams.set("start", String(docs.length));
    pageUrl.searchParams.set("limit", String(pageSize));

    const payload = validateCrisilPayload(await getJson(pageUrl.toString(), { timeoutMs, fetchImpl }));
    pages += 1;
    numFound = payload.numFound === undefined ? null : Number(payload.numFound);
    const fresh = payload.docs.filter((doc) => {
      const key = doc.schemeCode ?? `${doc.displayName ?? doc.schemeName}|${doc.planName}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (payload.docs.length > 0 && fresh.length === 0) {
      throw new CrisilFetchError(
        "format_changed",
        "CRISIL returned the same page twice; the \"start\"/\"limit\" paging parameters may have changed"
      );
    }
    docs.push(...fresh);

    const done = payload.docs.length === 0 ||
      payload.docs.length < pageSize ||
      (numFound !== null && docs.length >= numFound);
    if (done) break;
  }

  if (docs.length === 0) {
    throw new CrisilFetchError("format_changed", `CRISIL returned no ${invType} rankings for "${planLabel}"`);
  }
  if (numFound !== null && docs.length < numFound) {
    throw new CrisilFetchError(
      "format_changed",
      `Paging stopped at ${docs.length} of ${numFound} rows; the "start"/"limit" parameters may have changed`
    );
  }
  return { docs, numFound, pages };
}

async function getJson(url, { timeoutMs, fetchImpl }) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new CrisilFetchError("unavailable", `Could not reach CRISIL: ${error.message}`);
  }

  if (response.status === 404 || response.status === 410) {
    throw new CrisilFetchError("url_changed", `CRISIL returned HTTP ${response.status}`, { status: response.status });
  }
  if ([401, 403, 451].includes(response.status)) {
    throw new CrisilFetchError("blocked", `CRISIL refused the request (HTTP ${response.status})`, { status: response.status });
  }
  if (response.status === 429 || response.status >= 500) {
    throw new CrisilFetchError("unavailable", `CRISIL returned HTTP ${response.status}`, { status: response.status });
  }
  if (!response.ok) {
    throw new CrisilFetchError("url_changed", `CRISIL returned HTTP ${response.status}`, { status: response.status });
  }

  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new CrisilFetchError(
      "url_changed",
      "CRISIL did not return JSON (the URL probably points to a page, not the ranking data)",
      { status: response.status }
    );
  }
}

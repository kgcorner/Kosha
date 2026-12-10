import test from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../src/db/database.js";
import { createRepositories } from "../src/db/repositories.js";
import { createApp } from "../src/app.js";
import {
  CrisilFetchError,
  checkCrisilUrl,
  fetchCrisilRankings,
  validateCrisilPayload
} from "../src/services/crisilFetcher.js";
import { CrisilRatingService, parseRankingText } from "../src/services/crisilRatingService.js";

const BASE = "https://example.test/mf_rating.mfRating.json";
const NEW_BASE = "https://example.test/v2/mf_rating.mfRating.json";

// Synthetic rows in CRISIL's endpoint format (not real CRISIL data).
function doc(displayName, rank, plan = "Direct Plan", extra = {}) {
  return {
    invTypeId: "1",
    schemeCode: `X-${displayName}`,
    cprCategoryName: "Small Cap Fund",
    displayName,
    schemeName: `${displayName} - ${plan === "Regular" ? "Regular" : "Direct"} Plan - Growth`,
    planName: plan,
    categoryName: "Small Cap Fund",
    invtype: "Equity",
    crisilCprRanking: String(rank),
    fundName: `${displayName.split(" ")[0]} Mutual Fund`,
    cprDate: "Sep 30, 2026",
    ...extra
  };
}

function jsonResponse(body, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

/** Fake fetch serving `docs` in pages, recording requested URLs. */
function pagedFetch(docs, { base = BASE } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const parsed = new URL(url);
    if (`${parsed.origin}${parsed.pathname}` !== base) return new Response("<html>Not found</html>", { status: 404 });
    const start = Number(parsed.searchParams.get("start"));
    const limit = Number(parsed.searchParams.get("limit"));
    return jsonResponse({ docs: docs.slice(start, start + limit), numFound: docs.length });
  };
  return { impl, calls };
}

test("validateCrisilPayload accepts the endpoint format and rejects others", () => {
  assert.doesNotThrow(() => validateCrisilPayload({ docs: [doc("Axis Small Cap Fund", 2)], numFound: 1 }));
  for (const bad of [null, [], { rows: [] }, { docs: [{ displayName: "X" }] }, { docs: [], numFound: "lots" }]) {
    assert.throws(() => validateCrisilPayload(bad), (error) => error instanceof CrisilFetchError && error.kind === "format_changed");
  }
});

test("checkCrisilUrl rejects non-URLs and non-http schemes", () => {
  assert.equal(checkCrisilUrl(` ${BASE} `), BASE);
  assert.throws(() => checkCrisilUrl("not a url"), /Invalid CRISIL URL/);
  assert.throws(() => checkCrisilUrl("file:///etc/passwd"), /Invalid CRISIL URL/);
});

test("fetchCrisilRankings pages until numFound and sets plan/invType", async () => {
  const docs = Array.from({ length: 120 }, (_, index) => doc(`Fund${index} Small Cap Fund`, (index % 5) + 1));
  const { impl, calls } = pagedFetch(docs);
  const result = await fetchCrisilRankings({ url: `${BASE}?categoryName=&limit=7`, plan: "direct", fetchImpl: impl });
  assert.equal(result.docs.length, 120);
  assert.equal(result.pages, 3);
  const first = new URL(calls[0]);
  assert.equal(first.searchParams.get("planName"), "Direct Plan");
  assert.equal(first.searchParams.get("invType"), "Equity");
  assert.equal(first.searchParams.get("limit"), "50");
  assert.deepEqual(calls.map((url) => new URL(url).searchParams.get("start")), ["0", "50", "100"]);

  const regular = pagedFetch([doc("Axis Small Cap Fund", 1, "Regular")]);
  await fetchCrisilRankings({ url: BASE, plan: "regular", fetchImpl: regular.impl });
  assert.equal(new URL(regular.calls[0]).searchParams.get("planName"), "Regular");
});

test("fetchCrisilRankings classifies failures", async () => {
  const kinds = async (impl) => {
    try {
      await fetchCrisilRankings({ url: BASE, fetchImpl: impl });
      return "ok";
    } catch (error) {
      return error.kind;
    }
  };
  assert.equal(await kinds(async () => new Response("gone", { status: 404 })), "url_changed");
  assert.equal(await kinds(async () => new Response("<html>CRISIL</html>", { status: 200 })), "url_changed");
  assert.equal(await kinds(async () => new Response("no", { status: 403 })), "blocked");
  assert.equal(await kinds(async () => new Response("busy", { status: 503 })), "unavailable");
  assert.equal(await kinds(async () => { throw new TypeError("fetch failed"); }), "unavailable");
  assert.equal(await kinds(async () => jsonResponse({ results: [] })), "format_changed");
  assert.equal(await kinds(async () => jsonResponse({ docs: [], numFound: 0 })), "format_changed");
  // Paging ignored: same first page every time, so it can never reach numFound.
  const page = Array.from({ length: 50 }, (_, index) => doc(`F${index} Fund`, 1));
  assert.equal(await kinds(async () => jsonResponse({ docs: page, numFound: 500 })), "format_changed");
});

test("parseRankingText reads the endpoint JSON, preferring displayName and planName", () => {
  const { rows } = parseRankingText(JSON.stringify({
    docs: [
      doc("Invesco India Focused Fund", 1, "Regular", { schemeName: "Invesco India Focused Fund - Growth" }),
      doc("Axis Small Cap Fund", 3, "Direct Plan", { displayName: "" })
    ],
    numFound: 2
  }));
  assert.deepEqual(rows[0], {
    scheme: "Invesco India Focused Fund",
    rank: 1,
    rank_date: "2026-09-30",
    category: "Small Cap Fund",
    fund_house: "Invesco Mutual Fund",
    plan: "regular"
  });
  assert.equal(rows[1].scheme, "Axis Small Cap Fund - Direct Plan - Growth", "falls back to schemeName");
  assert.equal(rows[1].plan, "direct");
});

function setup(fetchImpl) {
  const db = createDatabase(":memory:");
  const repositories = createRepositories(db);
  const service = new CrisilRatingService({
    repositories,
    configuration: { url: BASE, overrides_path: null },
    fetchImpl,
    log: { warn() {} }
  });
  repositories.funds.upsert({ name: "Axis Small Cap Fund", url: "u://axis", category: "Small Cap" });
  repositories.funds.upsert({ name: "HDFC Small Cap Fund", url: "u://hdfc", category: "Small Cap" });
  return { repositories, service };
}

test("fetchAndImport stores rankings and an ok status", async () => {
  const { impl } = pagedFetch([doc("Axis Small Cap Fund", 2), doc("HDFC Small Cap Fund", 4)]);
  const { repositories, service } = setup(impl);
  const result = await service.fetchAndImport();
  assert.equal(result.imported, 2);
  assert.equal(result.matched, 2);
  assert.equal(result.source.state, "ok");
  assert.equal(result.source.needs_attention, false);
  assert.equal(result.source.url_is_default, true);
  assert.ok(result.source.last_success_at);
  assert.equal(repositories.funds.list().find((fund) => fund.name === "Axis Small Cap Fund").crisil_rank, 2);
});

test("a failed fetch keeps rankings and flags the URL; a new URL is saved only if it works", async () => {
  const docs = [doc("Axis Small Cap Fund", 2)];
  let server = pagedFetch(docs);
  const { repositories, service } = setup((url) => server.impl(url));
  await service.fetchAndImport();

  // CRISIL moves the endpoint.
  server = pagedFetch(docs, { base: NEW_BASE });
  await assert.rejects(service.fetchAndImport(), (error) => error.kind === "url_changed");
  let status = service.report().source;
  assert.equal(status.state, "error");
  assert.equal(status.error_kind, "url_changed");
  assert.equal(status.needs_attention, true);
  assert.ok(status.last_success_at, "last success is kept");
  assert.equal(repositories.ratings.listCrisilRankings().length, 1, "old rankings are kept");

  // A wrong candidate URL is rejected and not saved; the status is unchanged.
  await assert.rejects(service.fetchAndImport({ url: "https://example.test/wrong.json" }), (error) => error.kind === "url_changed");
  assert.equal(service.report().source.url, BASE);

  // The right one is saved and clears the warning.
  const fixed = await service.fetchAndImport({ url: NEW_BASE });
  assert.equal(fixed.source.url, NEW_BASE);
  assert.equal(fixed.source.url_is_default, false);
  assert.equal(fixed.source.needs_attention, false);
  // Later scheduled fetches use the saved URL.
  await service.fetchAndImport();
  status = service.report().source;
  assert.equal(status.state, "ok");
  assert.equal(status.url, NEW_BASE);
});

test("an unavailable endpoint is reported but doesn't ask for a new URL", async () => {
  const { service } = setup(async () => new Response("busy", { status: 503 }));
  await assert.rejects(service.fetchAndImport(), (error) => error.kind === "unavailable");
  const status = service.report().source;
  assert.equal(status.error_kind, "unavailable");
  assert.equal(status.needs_attention, false);
});

test("importPayload accepts only the endpoint format", () => {
  const { service } = setup(async () => jsonResponse({}));
  const result = service.importPayload({ docs: [doc("Axis Small Cap Fund", 1)], numFound: 1 });
  assert.equal(result.matched, 1);
  assert.ok(result.source.last_upload_at);
  assert.throws(() => service.importPayload({ rankings: [] }), /Invalid CRISIL file/);
});

test("API: fetch, import and status", async () => {
  let server = pagedFetch([doc("Axis Small Cap Fund", 1)]);
  const { repositories, service } = setup((url) => server.impl(url));
  const http = createApp({ repositories, ratingService: service }).listen(0);
  const base = `http://127.0.0.1:${http.address().port}/api/ratings/crisil`;
  const post = (path, body) => fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  try {
    let response = await post("/fetch", {});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).matched, 1);

    server = pagedFetch([doc("Axis Small Cap Fund", 1)], { base: NEW_BASE });
    response = await post("/fetch", {});
    assert.equal(response.status, 502);
    assert.equal((await response.json()).kind, "url_changed");
    assert.equal((await (await fetch(base)).json()).source.needs_attention, true);

    response = await post("/fetch", { url: "ftp://nope" });
    assert.equal(response.status, 400);

    response = await post("/fetch", { url: NEW_BASE });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).source.url, NEW_BASE);

    response = await post("/import", { docs: [doc("HDFC Small Cap Fund", 5)], numFound: 1 });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).matched, 1);

    response = await post("/import", { hello: "world" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Invalid CRISIL file/);
  } finally {
    http.close();
  }
});

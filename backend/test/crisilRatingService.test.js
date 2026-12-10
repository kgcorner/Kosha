import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDatabase } from "../src/db/database.js";
import { createRepositories } from "../src/db/repositories.js";
import { createApp } from "../src/app.js";
import { ScrapeJob } from "../src/services/scrapeJob.js";
import {
  CrisilRatingService,
  matchFunds,
  nameTokens,
  parseDate,
  parseRank,
  parseRankingText
} from "../src/services/crisilRatingService.js";

const quietLog = { warn() {}, log() {} };

function setup({ overrides } = {}) {
  const db = createDatabase(":memory:");
  const repositories = createRepositories(db);
  const dir = mkdtempSync(path.join(tmpdir(), "kosha-crisil-"));
  if (overrides) writeFileSync(path.join(dir, "overrides.json"), JSON.stringify(overrides));
  const service = new CrisilRatingService({
    repositories,
    configuration: { overrides_path: "overrides.json" },
    backendRoot: dir,
    log: quietLog
  });
  return { db, repositories, service, dir };
}

test("nameTokens drops plan/option words and joins 'X cap'", () => {
  assert.deepEqual(nameTokens("HDFC Mid-Cap Opportunities Fund - Direct Plan - Growth"), ["hdfc", "midcap", "opportunities"]);
  assert.deepEqual(nameTokens("Nippon India Small Cap Fund"), ["nippon", "india", "smallcap"]);
  assert.deepEqual(nameTokens("Kotak Large & Midcap Fund"), ["kotak", "large", "and", "midcap"]);
});

test("nameTokens drops former-name notes, closed or truncated, and 'Tax Saver'", () => {
  assert.deepEqual(nameTokens("ICICI Prudential Large Cap Fund (erstwhile Bluechip Fund"), ["icici", "prudential", "largecap"]);
  assert.deepEqual(nameTokens("ICICI Prudential Value Fund (erstwhile Value Discovery Fund)"), ["icici", "prudential", "value"]);
  assert.deepEqual(nameTokens("Sundaram Large Cap Fund ( Formerly Know as Sundaram Blue Chip Fund"), ["sundaram", "largecap"]);
  assert.deepEqual(nameTokens("HDFC Large Cap Fund formerly known as HDFC Top 100 Fund"), ["hdfc", "largecap"]);
  assert.deepEqual(nameTokens("Kotak Mid Cap Fund (formerly Emerging Equity) - Direct Plan"), ["kotak", "midcap"]);
  assert.deepEqual(nameTokens("Tata ELSS \u2013 Tax Saver Fund"), nameTokens("Tata ELSS Fund"));
});

test("parseRank and parseDate accept CRISIL spellings", () => {
  assert.equal(parseRank("Crisil Fund Rank 2"), 2);
  assert.equal(parseRank("1"), 1);
  assert.equal(parseRank(5), 5);
  assert.equal(parseRank("NA"), null);
  assert.equal(parseRank("Rank 7"), null);
  assert.equal(parseDate("30-Sep-2026"), "2026-09-30");
  assert.equal(parseDate("Sep 30, 2026"), "2026-09-30");
  assert.equal(parseDate("30/09/2026"), "2026-09-30");
  assert.equal(parseDate("2026-09-30"), "2026-09-30");
  assert.equal(parseDate("Q2 FY27"), "Q2 FY27");
});

test("parses a TSV copied from the ranking page", () => {
  const text = [
    "SCHEME\tRank\tDate",
    "Nippon India Small Cap Fund - Direct Plan - Growth\t1\t30-Sep-2026",
    "HDFC Small Cap Fund - Direct Plan - Growth\tCrisil Fund Rank 3\t30-Sep-2026",
    "New Fund - Direct Plan - Growth\tNA\t30-Sep-2026"
  ].join("\n");
  const { rows, skipped } = parseRankingText(text);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    scheme: "Nippon India Small Cap Fund - Direct Plan - Growth",
    rank: 1,
    rank_date: "2026-09-30",
    category: null,
    fund_house: null,
    plan: "direct"
  });
  assert.equal(rows[1].rank, 3);
  assert.equal(skipped.length, 1);
});

test("parses quoted CSV and JSON, and applies defaults", () => {
  const csv = 'Scheme Name,CRISIL Rank,Category\n"Axis Small Cap Fund, Direct",2,Small Cap Fund\n';
  const parsed = parseRankingText(csv, { rank_date: "2026-09-30", plan: "regular" });
  assert.equal(parsed.rows[0].scheme, "Axis Small Cap Fund, Direct");
  assert.equal(parsed.rows[0].plan, "direct", "plan in the name wins over the default");
  assert.equal(parsed.rows[0].rank_date, "2026-09-30");
  assert.equal(parsed.rows[0].category, "Small Cap Fund");

  const json = parseRankingText(JSON.stringify({ rankings: [{ Scheme: "SBI Small Cap Fund", Rank: 4 }] }), { plan: "direct" });
  assert.equal(json.rows[0].rank, 4);
  assert.equal(json.rows[0].plan, "direct");
});

test("rejects a file without scheme/rank columns", () => {
  assert.throws(() => parseRankingText("a,b\n1,2"), /needs "scheme" and "rank" columns/);
});

test("nameScore ignores the shared fund-house prefix", async () => {
  const { nameScore } = await import("../src/services/crisilRatingService.js");
  const tokens = (name) => nameTokens(name);
  assert.equal(nameScore(tokens("Aditya Birla Sun Life Multi Cap Fund"), tokens("Aditya Birla Sun Life Conglomerate Fund")), 0);
  assert.ok(nameScore(tokens("Aditya Birla Sun Life Small Cap Fund"), tokens("Aditya Birla Sun Life Midcap Fund")) < 0.85);
  assert.equal(nameScore(tokens("HSBC Midcap Fund"), tokens("HSBC Mid Cap Fund")), 1);
  assert.equal(nameScore(tokens("Axis Small Cap Fund"), tokens("Axis Small Cap Index Fund")), 0);
  assert.equal(nameScore(tokens("JM ELSS Tax Saver Fund"), tokens("JM ELSS - Tax Saver Fund")), 1);
});

test("matchFunds: same fund house only, preferred plan, threshold", () => {
  const funds = [
    { id: 1, name: "Nippon India Small Cap Fund", category: "Small Cap" },
    { id: 2, name: "HDFC Small Cap Fund", category: "Small Cap" },
    { id: 3, name: "Axis Small Cap Fund", category: "Small Cap" },
    { id: 4, name: "Quant Small Cap Fund", category: "Small Cap" }
  ];
  const rankings = [
    { scheme: "Nippon India Small Cap Fund - Regular Plan - Growth", rank: 3, plan: "regular" },
    { scheme: "Nippon India Small Cap Fund - Direct Plan - Growth", rank: 2, plan: "direct" },
    { scheme: "HDFC Mid-Cap Opportunities Fund - Direct Plan - Growth", rank: 1, plan: "direct" },
    { scheme: "Axis Nifty Smallcap 50 Index Fund - Direct Plan", rank: 1, plan: "direct" },
    // Same words, different fund house: must not match Quant.
    { scheme: "Kotak Small Cap Fund - Direct Plan - Growth", rank: 1, plan: "direct" }
  ];
  const matches = matchFunds(funds, rankings, { plan: "direct", min_score: 0.85 });
  assert.deepEqual(matches.map((match) => [match.fund_id, match.rank]), [[1, 2]]);
  assert.equal(matches[0].match_method, "auto");
  assert.equal(matches[0].match_score, 1);
});

test("matchFunds falls back to the other plan when the preferred one is missing", () => {
  const funds = [{ id: 1, name: "Axis Value Fund", category: "Value" }];
  const regularOnly = [{ scheme: "Axis Value Fund", rank: 2, plan: "regular" }];
  assert.deepEqual(matchFunds(funds, regularOnly, { plan: "direct" }).map((match) => match.rank), [2]);
  const both = [...regularOnly, { scheme: "Axis Value Fund", rank: 1, plan: "direct" }];
  assert.deepEqual(matchFunds(funds, both, { plan: "direct" }).map((match) => match.rank), [1]);
  assert.deepEqual(matchFunds(funds, both, { plan: "regular" }).map((match) => match.rank), [2]);
});

test("service imports, maps, applies overrides and reports gaps", () => {
  const { repositories, service } = setup({
    overrides: {
      "_comment": "ignored",
      "Aditya Birla Sun Life Small Cap Fund": "ABSL Small Cap Fund - Direct Plan - Growth",
      "Quant Small Cap Fund": null
    }
  });
  const nippon = repositories.funds.upsert({ name: "Nippon India Small Cap Fund", url: "u://nippon", category: "Small Cap" });
  const absl = repositories.funds.upsert({ name: "Aditya Birla Sun Life Small Cap Fund", url: "u://absl", category: "Small Cap" });
  repositories.funds.upsert({ name: "Quant Small Cap Fund", url: "u://quant", category: "Small Cap" });
  repositories.funds.upsert({ name: "Tata Small Cap Fund", url: "u://tata", category: "Small Cap" });

  const result = service.importText([
    "SCHEME\tRank\tDate",
    "Nippon India Small Cap Fund - Direct Plan - Growth\t1\t30-Sep-2026",
    "ABSL Small Cap Fund - Direct Plan - Growth\t4\t30-Sep-2026",
    "Quant Small Cap Fund - Direct Plan - Growth\t1\t30-Sep-2026"
  ].join("\n"));

  assert.equal(result.imported, 3);
  assert.equal(result.matched, 2);
  assert.deepEqual(result.unmatched.map((fund) => fund.name).sort(), ["Quant Small Cap Fund", "Tata Small Cap Fund"]);

  const listed = Object.fromEntries(repositories.funds.list().map((fund) => [fund.id, fund]));
  assert.equal(listed[nippon.id].crisil_rank, 1);
  assert.equal(listed[nippon.id].crisil_rank_date, "2026-09-30");
  assert.equal(listed[nippon.id].crisil_match, "auto");
  assert.equal(listed[absl.id].crisil_rank, 4);
  assert.equal(listed[absl.id].crisil_match, "manual");

  const report = service.report();
  assert.equal(report.rankings, 3);
  assert.deepEqual(report.rank_dates, ["2026-09-30"]);
  assert.equal(report.matched, 2);
});

test("reports near misses and CRISIL rows that matched no fund", () => {
  const { repositories, service } = setup();
  repositories.funds.upsert({ name: "Axis Flexi Cap Fund", url: "u://axis-flexi", category: "Flexi Cap" });
  repositories.funds.upsert({ name: "Kotak Emerging Equity Fund", url: "u://kotak", category: "Mid Cap" });
  repositories.funds.upsert({ name: "HDFC Focused 30 Fund", url: "u://hdfc", category: "Focused" });
  const result = service.importText([
    "Scheme Name,Rank,Category",
    "Axis Flexi Cap Fund - Direct Plan - Growth,2,Flexi Cap Fund",
    "Kotak Midcap Fund - Direct Plan - Growth,1,Mid Cap Fund",
    "HDFC Focused Fund - Direct Plan - Growth,3,Focused Fund",
    "HDFC Nifty 50 ETF,1,Index Funds/ETFs"
  ].join("\n"));

  assert.equal(result.matched, 1);
  assert.deepEqual(
    result.near_misses.map((row) => [row.fund_name, row.closest_scheme, row.score]),
    [["HDFC Focused 30 Fund", "HDFC Focused Fund - Direct Plan - Growth", 0.8]],
    "a rename with no shared words (Kotak) is not a near miss; the overrides file handles it"
  );
  assert.deepEqual(
    result.unused_rankings.map((row) => row.scheme),
    ["Kotak Midcap Fund - Direct Plan - Growth", "HDFC Focused Fund - Direct Plan - Growth"],
    "index funds/ETFs are left out"
  );
  assert.equal(service.report().unused_rankings.length, 2);
});

test("a new import replaces the old rankings and mappings", () => {
  const { repositories, service } = setup();
  const fund = repositories.funds.upsert({ name: "SBI Small Cap Fund", url: "u://sbi", category: "Small Cap" });
  service.importText("Scheme,Rank\nSBI Small Cap Fund - Direct Plan - Growth,2\n");
  service.importText("Scheme,Rank\nHDFC Small Cap Fund - Direct Plan - Growth,1\n");
  assert.equal(repositories.ratings.listCrisilRankings().length, 1);
  assert.equal(repositories.funds.list().find((row) => row.id === fund.id).crisil_rank, null);
});

test("an empty import is rejected and leaves stored rankings alone", () => {
  const { repositories, service } = setup();
  service.importText("Scheme,Rank\nSBI Small Cap Fund,2\n");
  assert.throws(() => service.importText("Scheme,Rank\nSBI Small Cap Fund,NA\n"), /No CRISIL rankings found/);
  assert.equal(repositories.ratings.listCrisilRankings().length, 1);
});

test("GET /api/ratings/crisil returns the coverage report", async () => {
  const { repositories, service } = setup();
  repositories.funds.upsert({ name: "SBI Small Cap Fund", url: "u://sbi", category: "Small Cap" });
  service.importText("Scheme,Rank\nSBI Small Cap Fund - Direct Plan - Growth,2\n");

  const server = createApp({ repositories, ratingService: service }).listen(0);
  try {
    const { port } = server.address();
    const body = await (await fetch(`http://127.0.0.1:${port}/api/ratings/crisil`)).json();
    assert.equal(body.matched, 1);
    assert.equal(body.funds, 1);
    const funds = await (await fetch(`http://127.0.0.1:${port}/api/funds`)).json();
    assert.equal(funds[0].crisil_rank, 2);
  } finally {
    server.close();
  }
});

test("scrape job re-maps ratings after fund discovery and survives a rematch error", async () => {
  const db = createDatabase(":memory:");
  const repositories = createRepositories(db);
  let calls = 0;
  const build = (ratingService) => new ScrapeJob({
    mutualFundScraper: { async run() { return []; } },
    stockScraper: { async run() { return { stocks: 0 }; } },
    aggregationService: { async run() {} },
    jobs: repositories.jobs,
    categoryChanges: { detect: () => ({ added: 0, removed: 0 }) },
    ratingService
  });

  const ok = build({ rematch() { calls += 1; return { funds: 0, matched: 0, unmatched: [] }; } });
  const first = repositories.jobs.create();
  await ok.execute(first.id);
  assert.equal(calls, 1);
  assert.equal(repositories.jobs.get(first.id).status, "completed");

  const broken = build({ rematch() { throw new Error("boom"); } });
  const second = repositories.jobs.create();
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await broken.execute(second.id);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(repositories.jobs.get(second.id).status, "completed");
});

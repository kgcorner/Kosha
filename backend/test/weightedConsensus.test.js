import test from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../src/db/database.js";
import { createRepositories, normaliseConsensusWeights } from "../src/db/repositories.js";
import { createApp } from "../src/app.js";

// Funds:  A Small Cap rank 1 (1.5) · B Small Cap rank 5 (0.5) · C Small Cap unrated (1)
//         D Mid Cap rank 2 (1.25)
// Stocks: X held by A, B, C   → rated 2.00, weighted 3.00, 3 funds
//         Y held by C, D      → rated 1.25, weighted 2.25, 2 funds
//         Z held by A         → rated 1.50, weighted 1.50, 1 fund
function setup() {
  const db = createDatabase(":memory:");
  const repositories = createRepositories(db);
  const fund = (name, category) => repositories.funds.upsert({ name, url: `u://${name}`, category });
  const a = fund("A", "Small Cap");
  const b = fund("B", "Small Cap");
  const c = fund("C", "Small Cap");
  const d = fund("D", "Mid Cap");
  const hold = (f, names) =>
    repositories.holdings.replaceFundHoldings(f.id, names.map((name) => ({ name, url: null, weightPercentage: 1 })));
  hold(a, ["X Ltd", "Z Ltd"]);
  hold(b, ["X Ltd"]);
  hold(c, ["X Ltd", "Y Ltd"]);
  hold(d, ["Y Ltd"]);
  repositories.aggregation.recompute();
  const rating = (f, rank) => ({ fund_id: f.id, rank, rank_date: "2026-09-30", source_scheme: f.name, match_score: 1, match_method: "auto" });
  repositories.ratings.replaceFundRatings("crisil", [rating(a, 1), rating(b, 5), rating(d, 2)]);
  return { db, repositories, funds: { a, b, c, d } };
}

const pick = (rows) => rows.map((row) => [row.name, row.rank, row.rated_consensus, row.weighted_consensus, row.rated_funds]);

test("global leaderboard carries both weighted figures and keeps the fund-count rank by default", () => {
  const { repositories } = setup();
  assert.deepEqual(pick(repositories.aggregation.leaderboard(10, 0)), [
    ["X Ltd", 1, 2, 3, 2],
    ["Y Ltd", 2, 1.25, 2.25, 1],
    ["Z Ltd", 3, 1.5, 1.5, 1]
  ]);
});

test("sort=rated and sort=weighted re-rank by those figures", () => {
  const { repositories } = setup();
  assert.deepEqual(
    pick(repositories.aggregation.leaderboard(10, 0, null, { sort: "rated" })).map(([name, rank]) => [name, rank]),
    [["X Ltd", 1], ["Z Ltd", 2], ["Y Ltd", 3]]
  );
  assert.deepEqual(
    pick(repositories.aggregation.leaderboard(10, 0, null, { sort: "weighted" })).map(([name, rank]) => [name, rank]),
    [["X Ltd", 1], ["Y Ltd", 2], ["Z Ltd", 3]]
  );
  // Paging keeps the global rank.
  assert.deepEqual(
    pick(repositories.aggregation.leaderboard(1, 1, null, { sort: "rated" })).map(([name, rank]) => [name, rank]),
    [["Z Ltd", 2]]
  );
});

test("a category leaderboard weighs only that category's funds", () => {
  const { repositories } = setup();
  const rows = repositories.aggregation.leaderboard(10, 0, "Small Cap");
  assert.deepEqual(pick(rows), [
    ["X Ltd", 1, 2, 3, 2],
    ["Y Ltd", 2, 0, 1, 0], // ties with Z on fund count and weight: name order
    ["Z Ltd", 3, 1.5, 1.5, 1]
  ]);
  const rated = repositories.aggregation.leaderboard(10, 0, "Small Cap", { sort: "rated" });
  assert.deepEqual(rated.map((row) => row.name), ["X Ltd", "Z Ltd", "Y Ltd"]);
  const mid = repositories.aggregation.leaderboard(10, 0, "Mid Cap", { sort: "weighted" });
  assert.deepEqual(pick(mid), [["Y Ltd", 1, 1.25, 1.25, 1]]);
});

test("weights are configurable and ratings changes show up without a recompute", () => {
  const { repositories, funds } = setup();
  const weights = { 1: 2, 2: 1, 3: 1, 4: 1, 5: 0, unrated: 0.5 };
  const [x] = repositories.aggregation.leaderboard(1, 0, null, { weights });
  assert.equal(x.rated_consensus, 2); // A 2 + B 0
  assert.equal(x.weighted_consensus, 2.5); // + C 0.5

  repositories.ratings.replaceFundRatings("crisil", [
    { fund_id: funds.c.id, rank: 1, rank_date: null, source_scheme: "C", match_score: 1, match_method: "manual" }
  ]);
  const [after] = repositories.aggregation.leaderboard(1, 0);
  assert.equal(after.rated_consensus, 1.5);
  assert.equal(after.weighted_consensus, 3.5); // A 1 + B 1 + C 1.5
});

test("signalFor includes the weighted figures for one stock", () => {
  const { repositories, db } = setup();
  const x = db.prepare("SELECT id FROM stocks WHERE name = 'X Ltd'").get();
  const signal = repositories.aggregation.signalFor(x.id);
  assert.equal(signal.funds_holding, 3);
  assert.equal(signal.rated_consensus, 2);
  assert.equal(signal.weighted_consensus, 3);
  assert.equal(signal.rated_funds, 2);
});

test("invalid weights and sorts are rejected", () => {
  assert.throws(() => normaliseConsensusWeights({ 1: -1 }), /Invalid consensus weight for "1"/);
  assert.throws(() => normaliseConsensusWeights({ unrated: "lots" }), /Invalid consensus weight for "unrated"/);
  const { repositories } = setup();
  assert.throws(() => repositories.aggregation.leaderboard(10, 0, null, { sort: "price" }), /Unknown leaderboard sort/);
});

test("API: leaderboard sort parameter and stock detail fields", async () => {
  const { repositories, db } = setup();
  const server = createApp({ repositories }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const rated = await (await fetch(`${base}/stocks/leaderboard?sort=rated`)).json();
    assert.deepEqual(rated.map((row) => row.name), ["X Ltd", "Z Ltd", "Y Ltd"]);
    assert.equal(rated[0].weighted_consensus, 3);

    const bad = await fetch(`${base}/stocks/leaderboard?sort=price`);
    assert.equal(bad.status, 400);

    const x = db.prepare("SELECT id FROM stocks WHERE name = 'X Ltd'").get();
    const detail = await (await fetch(`${base}/stocks/${x.id}`)).json();
    assert.equal(detail.fund_signal.rated_consensus, 2);
    assert.equal(detail.fund_signal.weighted_consensus, 3);
  } finally {
    server.close();
  }
});

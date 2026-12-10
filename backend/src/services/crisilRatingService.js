import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * CRISIL Mutual Fund Ranking (CMFR) for tracked funds.
 *
 * CRISIL publishes ranks (1 = best … 5) by scheme *name* only, with no ISIN or
 * AMFI code, so funds are matched by a normalised name:
 *
 *   1. `importFiles()` / `importText()` parses a CSV/TSV/JSON export of
 *      CRISIL's ranking table and replaces the stored rankings.
 *   2. `rematch()` maps every tracked fund to its best ranking row:
 *      manual override first, then fuzzy name match (same fund house required,
 *      preferred plan, soft category check) above `min_score`.
 *
 * Rankings are quarterly and backward-looking; treat them as a filter, not a
 * signal. CRISIL's terms are unclear on redistribution, so the imported data
 * stays in the local database and is never committed.
 */
export const CRISIL_DEFAULTS = Object.freeze({
  plan: "direct",
  min_score: 0.85,
  overrides_path: "./config/crisil.overrides.json"
});

export const AGENCY = "crisil";

const HEADER_ALIASES = {
  scheme: ["scheme", "scheme name", "scheme_name", "fund", "fund name", "fund_name", "name"],
  rank: ["rank", "crisil rank", "crisil fund rank", "crisil_rank", "cmfr", "fund rank"],
  rank_date: ["date", "rank date", "rank_date", "ranking date", "ranking_date", "as of", "as_of", "quarter"],
  category: ["category", "scheme category", "fund category"],
  fund_house: ["fund house", "fund_house", "amc", "amc name"],
  plan: ["plan", "plan type", "plan_type"]
};

// Words that describe the share class, not the scheme; dropped before matching.
const NOISE_WORDS = new Set([
  "direct", "regular", "plan", "growth", "option", "options", "idcw", "dividend", "payout",
  "reinvestment", "fund", "scheme", "the", "open", "ended", "an", "of", "g", "dir", "reg"
]);

export class CrisilRatingService {
  constructor({ repositories, configuration = {}, backendRoot = process.cwd(), log = console }) {
    this.repositories = repositories;
    this.options = { ...CRISIL_DEFAULTS, ...configuration };
    this.backendRoot = backendRoot;
    this.log = log;
  }

  /** Read and import one or more export files (they replace stored rankings together). */
  importFiles(filePaths, defaults = {}) {
    const rows = [];
    const skipped = [];
    for (const filePath of filePaths) {
      const parsed = parseRankingText(readFileSync(filePath, "utf8"), defaults);
      rows.push(...parsed.rows);
      skipped.push(...parsed.skipped.map((reason) => `${path.basename(filePath)}: ${reason}`));
    }
    return this.store(rows, skipped);
  }

  importText(text, defaults = {}) {
    const parsed = parseRankingText(text, defaults);
    return this.store(parsed.rows, parsed.skipped);
  }

  store(rows, skipped) {
    if (rows.length === 0) {
      throw new Error("No CRISIL rankings found in the import (need a header with scheme and rank columns)");
    }
    this.repositories.ratings.replaceCrisilRankings(rows);
    const report = this.rematch();
    return { imported: rows.length, skipped, ...report };
  }

  /** Re-map all tracked funds to the stored rankings. Safe to call after every scrape. */
  rematch() {
    const rankings = this.repositories.ratings.listCrisilRankings();
    const funds = this.repositories.funds.list();
    if (rankings.length === 0) {
      this.repositories.ratings.replaceFundRatings(AGENCY, []);
      return summarise(funds, []);
    }
    const matches = matchFunds(funds, rankings, { ...this.options, overrides: this.loadOverrides() });
    this.repositories.ratings.replaceFundRatings(AGENCY, matches);
    return summarise(funds, matches);
  }

  /** Coverage report for the API: what matched, what didn't, what's shaky. */
  report() {
    const funds = this.repositories.funds.list();
    const matches = this.repositories.ratings.listFundRatings(AGENCY);
    const rankings = this.repositories.ratings.listCrisilRankings();
    return {
      rankings: rankings.length,
      rank_dates: [...new Set(rankings.map((row) => row.rank_date).filter(Boolean))].sort(),
      ...summarise(funds, matches),
      min_score: this.options.min_score
    };
  }

  loadOverrides() {
    if (!this.options.overrides_path) return {};
    const resolved = path.resolve(this.backendRoot, this.options.overrides_path);
    if (!existsSync(resolved)) return {};
    try {
      const parsed = JSON.parse(readFileSync(resolved, "utf8"));
      if (!parsed || typeof parsed !== "object") return {};
      // Keys starting with "_" are comments/examples.
      return Object.fromEntries(Object.entries(parsed).filter(([key]) => !key.startsWith("_")));
    } catch (error) {
      this.log.warn(`[crisil] ignoring unreadable overrides file ${resolved}: ${error.message}`);
      return {};
    }
  }
}

function summarise(funds, matches) {
  const byFund = new Map(matches.map((match) => [match.fund_id, match]));
  const unmatched = funds
    .filter((fund) => !byFund.has(fund.id))
    .map((fund) => ({ id: fund.id, name: fund.name, category: fund.category }));
  const lowConfidence = matches
    .filter((match) => match.match_method === "auto" && match.match_score < 0.95)
    .map((match) => ({
      fund_id: match.fund_id,
      fund_name: funds.find((fund) => fund.id === match.fund_id)?.name ?? null,
      matched_scheme: match.source_scheme,
      score: Math.round(match.match_score * 100) / 100
    }));
  return {
    funds: funds.length,
    matched: matches.length,
    unmatched,
    low_confidence: lowConfidence
  };
}

// ---------------------------------------------------------------------------
// Matching

/**
 * Best ranking row per fund. `overrides` maps a Kosha fund name to a CRISIL
 * scheme name, or to null to mark the fund as deliberately unranked.
 */
export function matchFunds(funds, rankings, { plan = CRISIL_DEFAULTS.plan, min_score = CRISIL_DEFAULTS.min_score, overrides = {} } = {}) {
  const wantedPlan = normalisePlan(plan);
  const candidates = rankings.map((row) => {
    const tokens = nameTokens(row.scheme);
    return {
      row,
      tokens,
      house: tokens[0] ?? null,
      plan: normalisePlan(row.plan) ?? planFromName(row.scheme),
      categoryTokens: row.category ? categoryTokens(row.category) : null
    };
  });
  const overrideByName = new Map(
    Object.entries(overrides).map(([name, target]) => [nameKey(name), target])
  );

  const matches = [];
  for (const fund of funds) {
    const key = nameKey(fund.name);
    if (overrideByName.has(key)) {
      const target = overrideByName.get(key);
      if (target === null) continue;
      const targetKey = nameKey(target);
      const hit = pickPlan(candidates.filter((candidate) => nameKey(candidate.row.scheme) === targetKey), wantedPlan);
      if (hit) matches.push(toMatch(fund, hit, 1, "manual"));
      continue;
    }

    const fundTokens = nameTokens(fund.name);
    if (fundTokens.length === 0) continue;
    const fundCategory = fund.category ? categoryTokens(fund.category) : null;

    let best = null;
    for (const candidate of candidates) {
      // Fund house is the first word of every scheme name; never cross AMCs.
      if (candidate.house !== fundTokens[0]) continue;
      if (wantedPlan && candidate.plan && candidate.plan !== wantedPlan) continue;
      let score = dice(fundTokens, candidate.tokens);
      if (fundCategory && candidate.categoryTokens && dice(fundCategory, candidate.categoryTokens) < 0.5) {
        score -= 0.1;
      }
      // On a tie prefer the row whose plan is explicit and matches.
      if (!best || score > best.score || (score === best.score && candidate.plan === wantedPlan && best.candidate.plan !== wantedPlan)) {
        best = { candidate, score };
      }
    }
    if (best && best.score >= min_score) {
      matches.push(toMatch(fund, best.candidate, best.score, "auto"));
    }
  }
  return matches;
}

function pickPlan(candidates, wantedPlan) {
  return candidates.find((candidate) => candidate.plan === wantedPlan) ??
    candidates.find((candidate) => !candidate.plan) ??
    candidates[0] ??
    null;
}

function toMatch(fund, candidate, score, method) {
  return {
    fund_id: fund.id,
    rank: candidate.row.rank,
    rank_date: candidate.row.rank_date ?? null,
    source_scheme: candidate.row.scheme,
    match_score: Math.max(0, Math.min(1, score)),
    match_method: method
  };
}

/** Sørensen–Dice over unique tokens: 1 for identical sets, 0 for disjoint. */
export function dice(left, right) {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/** Name → comparable tokens, e.g. "HDFC Mid-Cap Opportunities Fund - Direct Plan - Growth" → ["hdfc","midcap","opportunities"]. */
export function nameTokens(name) {
  return baseText(name)
    .split(" ")
    .filter((token) => token && !NOISE_WORDS.has(token));
}

function nameKey(name) {
  return nameTokens(name).join(" ");
}

function categoryTokens(category) {
  return baseText(category).split(" ").filter((token) => token && token !== "fund" && token !== "funds");
}

function baseText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\((?:formerly|erstwhile)[^)]*\)/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    // "mid cap" / "mid-cap" / "midcap" all become one token.
    .replace(/\b(large|mid|small|flexi|multi|micro)\s+cap\b/g, "$1cap")
    .replace(/\s+/g, " ")
    .trim();
}

function planFromName(name) {
  const text = String(name ?? "").toLowerCase();
  if (/\bdirect\b|\bdir\b/.test(text)) return "direct";
  if (/\bregular\b|\breg\b/.test(text)) return "regular";
  return null;
}

function normalisePlan(value) {
  if (!value) return null;
  return planFromName(value);
}

// ---------------------------------------------------------------------------
// Parsing

/**
 * Parse a CRISIL ranking export. Accepts:
 *   - JSON: an array of row objects, or `{ "rankings": [...] }`
 *   - CSV or TSV (a table copied from the web page) with a header row
 * Column names are matched loosely (see HEADER_ALIASES). `defaults` fills
 * `plan`, `category` and `rank_date` for rows that don't carry them.
 */
export function parseRankingText(text, defaults = {}) {
  const trimmed = String(text ?? "").replace(/^﻿/, "").trim();
  if (!trimmed) return { rows: [], skipped: [] };

  let records;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed);
    records = Array.isArray(parsed) ? parsed : (parsed.rankings ?? parsed.data ?? []);
    records = records.map((record) => mapRecord(record));
  } else {
    const lines = trimmed.split(/\r?\n/).filter((line) => line.trim());
    const delimiter = lines[0].includes("\t") ? "\t" : ",";
    const header = splitLine(lines[0], delimiter).map((cell) => cell.trim().toLowerCase());
    const columns = resolveColumns(header);
    if (columns.scheme === undefined || columns.rank === undefined) {
      throw new Error(`CRISIL import needs "scheme" and "rank" columns; header was: ${header.join(" | ")}`);
    }
    records = lines.slice(1).map((line) => {
      const cells = splitLine(line, delimiter);
      const record = {};
      for (const [field, index] of Object.entries(columns)) record[field] = cells[index];
      return record;
    });
  }

  const rows = [];
  const skipped = [];
  for (const record of records) {
    const scheme = clean(record.scheme);
    const rank = parseRank(record.rank);
    if (!scheme) continue;
    if (rank === null) {
      skipped.push(`${scheme}: no rank (${clean(record.rank) ?? "empty"})`);
      continue;
    }
    rows.push({
      scheme,
      rank,
      rank_date: parseDate(clean(record.rank_date)) ?? parseDate(defaults.rank_date) ?? null,
      category: clean(record.category) ?? clean(defaults.category),
      fund_house: clean(record.fund_house),
      plan: normalisePlan(record.plan) ?? planFromName(scheme) ?? normalisePlan(defaults.plan)
    });
  }
  return { rows, skipped };
}

function mapRecord(record) {
  const lowered = Object.fromEntries(
    Object.entries(record ?? {}).map(([key, value]) => [key.trim().toLowerCase(), value])
  );
  const mapped = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const alias = aliases.find((name) => lowered[name] !== undefined);
    if (alias) mapped[field] = lowered[alias];
  }
  return mapped;
}

function resolveColumns(header) {
  const columns = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const index = header.findIndex((cell) => aliases.includes(cell));
    if (index >= 0) columns[field] = index;
  }
  return columns;
}

function splitLine(line, delimiter) {
  if (delimiter === "\t") return line.split("\t");
  const cells = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

function clean(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text && text !== "-" && text.toLowerCase() !== "na" ? text : null;
}

/** "1", "Rank 1", "Crisil Fund Rank 2" → 1..5; anything else → null. */
export function parseRank(value) {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
  const match = /\b([1-5])\b/.exec(String(value ?? ""));
  return match ? Number(match[1]) : null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Normalise common date spellings to YYYY-MM-DD; unknown formats are kept as given. */
export function parseDate(value) {
  const text = clean(value);
  if (!text) return null;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) return iso(match[1], match[2], match[3]);
  match = /^(\d{1,2})[-/ ]([a-z]{3})[a-z]*[-/ ,]+(\d{4})$/i.exec(text);
  if (match && MONTHS[match[2].toLowerCase()]) return iso(match[3], MONTHS[match[2].toLowerCase()], match[1]);
  match = /^([a-z]{3})[a-z]*[ -](\d{1,2}),?[ -](\d{4})$/i.exec(text);
  if (match && MONTHS[match[1].toLowerCase()]) return iso(match[3], MONTHS[match[1].toLowerCase()], match[2]);
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  if (match) return iso(match[3], match[2], match[1]);
  return text;
}

function iso(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

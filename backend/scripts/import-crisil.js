// Import CRISIL Mutual Fund Ranking exports and map them to tracked funds.
//
//   npm run crisil:import -- <file> [<file> ...] [--plan direct|regular] [--date 2026-09-30] [--category "Small Cap"]
//   npm run crisil:import -- --rematch          (re-map using rankings already stored)
//   npm run crisil:fetch [-- --url <new endpoint URL>]   (fetch from CRISIL's JSON endpoint)
//
// Files: CRISIL's own JSON ({ "docs": [...] }, as the endpoint returns it), CSV/TSV with a header (e.g. the table copied from CRISIL's ranking page
// and saved as .tsv/.csv: SCHEME, Rank, Date), or JSON rows. All files given
// together replace the stored rankings. --plan/--date/--category fill rows
// that lack those columns.
import "../src/env.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/database.js";
import { createRepositories } from "../src/db/repositories.js";
import { CrisilRatingService } from "../src/services/crisilRatingService.js";

const args = process.argv.slice(2);
const files = [];
const defaults = {};
let rematchOnly = false;
let fetchMode = false;
let fetchUrl;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--rematch") rematchOnly = true;
  else if (arg === "--fetch") fetchMode = true;
  else if (arg === "--url") fetchUrl = args[++index];
  else if (arg === "--plan") defaults.plan = args[++index];
  else if (arg === "--date") defaults.rank_date = args[++index];
  else if (arg === "--category") defaults.category = args[++index];
  else if (arg.startsWith("--")) fail(`Unknown option ${arg}`);
  else files.push(arg);
}
if (!rematchOnly && !fetchMode && files.length === 0) {
  fail("Usage: npm run crisil:import -- <file> [<file> ...] [--plan direct] [--date YYYY-MM-DD] [--category NAME] | --rematch | --fetch [--url URL]");
}

const { app } = loadConfig();
const db = createDatabase(app.database_path);
try {
  const service = new CrisilRatingService({
    repositories: createRepositories(db),
    configuration: app.ratings?.crisil,
    backendRoot: app.backend_root
  });
  let result;
  if (fetchMode) {
    try {
      result = await service.fetchAndImport({ url: fetchUrl });
    } catch (error) {
      if (error.name !== "CrisilFetchError") throw error;
      fail(`CRISIL fetch failed (${error.kind}): ${error.message}\n` +
        (error.kind === "unavailable"
          ? "Try again later, or import a saved JSON file."
          : "The endpoint URL may have changed: pass the new one with --url, or import a saved JSON file."));
    }
    console.log(`Fetched from ${result.source.url}`);
  } else {
    result = rematchOnly ? service.rematch() : service.importFiles(files, defaults);
  }

  if (!rematchOnly) {
    console.log(`Imported ${result.imported} CRISIL ranking row(s)`);
    for (const reason of result.skipped) console.log(`  skipped ${reason}`);
  }
  console.log(`Matched ${result.matched} of ${result.funds} tracked fund(s)`);
  if (result.low_confidence.length > 0) {
    console.log("\nCheck these matches (weaker name score):");
    for (const row of result.low_confidence) {
      console.log(`  ${row.score}  ${row.fund_name}  ->  ${row.matched_scheme}`);
    }
  }
  if (result.near_misses?.length > 0) {
    console.log("\nClosest CRISIL name for unmatched funds (possible renames; add to config/crisil.overrides.json if right):");
    for (const row of result.near_misses) {
      console.log(`  ${row.score}  ${row.fund_name}  ~  ${row.closest_scheme}`);
    }
  }
  if (result.unused_rankings?.length > 0) {
    console.log(`\nCRISIL rankings that matched no tracked fund (${result.unused_rankings.length}, index funds/ETFs excluded):`);
    for (const row of result.unused_rankings) console.log(`  [${row.category ?? "-"}] ${row.scheme} (rank ${row.rank})`);
  }
  if (result.unmatched.length > 0) {
    console.log("\nNo CRISIL rank found (unranked by CRISIL, or add to config/crisil.overrides.json):");
    for (const fund of result.unmatched) console.log(`  [${fund.category ?? "-"}] ${fund.name}`);
  }
} finally {
  db.close();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

// Import CRISIL Mutual Fund Ranking exports and map them to tracked funds.
//
//   npm run crisil:import -- <file> [<file> ...] [--plan direct|regular] [--date 2026-09-30] [--category "Small Cap"]
//   npm run crisil:import -- --rematch          (re-map using rankings already stored)
//
// Files: CSV/TSV with a header (e.g. the table copied from CRISIL's ranking page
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
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--rematch") rematchOnly = true;
  else if (arg === "--plan") defaults.plan = args[++index];
  else if (arg === "--date") defaults.rank_date = args[++index];
  else if (arg === "--category") defaults.category = args[++index];
  else if (arg.startsWith("--")) fail(`Unknown option ${arg}`);
  else files.push(arg);
}
if (!rematchOnly && files.length === 0) {
  fail("Usage: npm run crisil:import -- <file> [<file> ...] [--plan direct] [--date YYYY-MM-DD] [--category NAME] | --rematch");
}

const { app } = loadConfig();
const db = createDatabase(app.database_path);
try {
  const service = new CrisilRatingService({
    repositories: createRepositories(db),
    configuration: app.ratings?.crisil,
    backendRoot: app.backend_root
  });
  const result = rematchOnly ? service.rematch() : service.importFiles(files, defaults);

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

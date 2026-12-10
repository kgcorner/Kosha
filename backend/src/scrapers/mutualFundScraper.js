import { withPageIfNeeded } from "./browser.js";
import { normalizeCategories } from "./categoryList.js";

export class MutualFundScraper {
  constructor({ configuration, sourceRegistry, fundRepository }) {
    this.configuration = configuration;
    this.sourceRegistry = sourceRegistry;
    this.fundRepository = fundRepository;
  }

  async run() {
    const fundsByUrl = new Map();
    const categoriesWithFunds = new Set();
    const categories = this.categoryList();
    const needsBrowser = categories.some((category) => this.sourceRegistry.resolve(category.url).requiresBrowser !== false);

    await withPageIfNeeded(needsBrowser, this.configuration, async (page) => {
      for (const category of categories) {
        const adapter = this.sourceRegistry.resolve(category.url);
        console.log(`[scrape:funds] scanning category "${category.name}": ${category.url}`);
        const discovered = await adapter.discoverFunds(page, {
          ...this.configuration,
          category_url: category.url,
          category_xpath: category.xpath
        });
        console.log(`[scrape:funds] "${category.name}" -> ${discovered.length} fund(s) found`);
        if (discovered.length > 0) categoriesWithFunds.add(category.name);
        for (const fund of discovered) {
          fundsByUrl.set(fund.url, { ...fund, category: category.name });
        }
      }
    });

    const discovered = [...fundsByUrl.values()];
    const limit = this.configuration.scrape?.fund_limit ?? 0;
    const funds = limit > 0 ? discovered.slice(0, limit) : discovered;
    console.log(`[scrape:funds] ${discovered.length} unique fund(s) after de-dupe${limit > 0 ? `, limited to ${funds.length}` : ""}`);
    const stored = funds.map((fund) => this.fundRepository.upsert(fund));
    this.removed = limit > 0 ? [] : this.removeMissing([...categoriesWithFunds], discovered);
    return stored;
  }

  /**
   * Retire funds the source no longer lists, so stale rows (an old portfolio
   * ID, or rows from a previously used source) don't double-count holdings.
   * Only after a complete, unlimited discovery (a failed discovery throws
   * before this), and only in configured categories that returned funds, so
   * an empty response can't wipe a category.
   */
  removeMissing(categories, discovered) {
    if (typeof this.fundRepository.removeMissing !== "function") return [];
    const removed = this.fundRepository.removeMissing(categories, discovered.map((fund) => fund.url));
    if (removed.length > 0) {
      console.log(
        `[scrape:funds] removed ${removed.length} fund(s) no longer listed by the source: ` +
        removed.slice(0, 10).map((fund) => fund.name).join(", ") + (removed.length > 10 ? ", …" : "")
      );
    }
    return removed;
  }

  categoryList() {
    return normalizeCategories(this.configuration);
  }
}

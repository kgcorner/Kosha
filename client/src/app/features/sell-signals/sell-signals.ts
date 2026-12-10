import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { DataRefreshService } from '../../core/data-refresh';
import { formatTimestamp } from '../../core/format-timestamp';
import { CategoryChange } from '../../core/models/category-changes';
import { LoadState } from '../../core/models/load-state';
import { CategoryChangesResult, SellSignalsService } from '../../core/sell-signals';
import { Pager, firstItemNumber, pageSlice } from '../../shared/pager/pager';

export type SignalTab = 'removed' | 'added';

/**
 * Sell signals, one category at a time: a list of every category (followed or
 * not) with its removed/added counts and a follow toggle, and a detail panel
 * for the selected category with "Removed" and "Added" tabs, search, numbered
 * rows and paging. Totals count followed categories only.
 */
@Component({
  selector: 'app-sell-signals',
  imports: [RouterLink, Pager],
  templateUrl: './sell-signals.html',
  styleUrl: './sell-signals.scss',
})
export class SellSignals implements OnInit {
  private readonly sellSignals = inject(SellSignalsService);
  private readonly dataRefresh = inject(DataRefreshService);

  protected readonly timestamp = formatTimestamp;

  protected readonly state = signal<LoadState>('idle');
  protected readonly error = signal<string | null>(null);
  protected readonly hideEmpty = signal(false);

  protected readonly results = this.sellSignals.results;
  protected readonly followed = this.sellSignals.followed;
  protected readonly totalRemoved = this.sellSignals.totalRemoved;
  protected readonly totalAdded = this.sellSignals.totalAdded;

  /** User's pick; `null` means "choose a sensible default". */
  private readonly picked = signal<string | null>(null);
  protected readonly tab = signal<SignalTab>('removed');
  protected readonly search = signal('');
  protected readonly page = signal(1);
  protected readonly pageSize = signal(25);

  /** Followed categories first, then the rest; each group alphabetical. */
  protected readonly listedResults = computed(() => {
    const followed = this.followed();
    return this.results()
      .filter((result) => !this.hideEmpty() || this.hasChanges(result))
      .sort(
        (a, b) =>
          Number(followed.has(b.category)) - Number(followed.has(a.category)) ||
          a.category.localeCompare(b.category),
      );
  });

  protected readonly followedCount = computed(
    () => this.results().filter((result) => this.followed().has(result.category)).length,
  );

  /**
   * The category in the detail panel: the user's pick if still listed,
   * otherwise the followed category with the most removals, otherwise the first.
   */
  protected readonly selected = computed<CategoryChangesResult | null>(() => {
    const listed = this.listedResults();
    const picked = listed.find((result) => result.category === this.picked());
    if (picked) {
      return picked;
    }
    const followed = listed.filter((result) => this.followed().has(result.category));
    const byRemovals = [...followed].sort(
      (a, b) => (b.changes?.removed.length ?? 0) - (a.changes?.removed.length ?? 0),
    );
    return byRemovals[0] ?? listed[0] ?? null;
  });

  /** Stocks in the selected tab, filtered by the search box. */
  protected readonly tabItems = computed<CategoryChange[]>(() => {
    const changes = this.selected()?.changes;
    if (!changes) {
      return [];
    }
    const needle = this.search().trim().toLowerCase();
    const items = this.tab() === 'removed' ? changes.removed : changes.added;
    return needle === '' ? items : items.filter((item) => item.name.toLowerCase().includes(needle));
  });

  protected readonly pagedItems = computed(() =>
    pageSlice(this.tabItems(), this.page(), this.pageSize()),
  );
  protected readonly firstNumber = computed(() => firstItemNumber(this.page(), this.pageSize()));

  private readonly refreshEffect = effect(() => {
    if (this.dataRefresh.token() > 0) {
      this.load();
    }
  });

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.state.set('loading');
    this.error.set(null);
    this.sellSignals.loadCategories().subscribe({
      next: (categories) => {
        this.sellSignals.setCategories(categories);
        this.sellSignals.loadChanges().subscribe({
          next: (results) => {
            this.state.set(results.length === 0 ? 'empty' : 'success');
          },
          error: (error: unknown) => {
            this.error.set(messageOf(error));
            this.state.set('error');
          },
        });
      },
      error: (error: unknown) => {
        this.error.set(messageOf(error));
        this.state.set('error');
      },
    });
  }

  protected retry(): void {
    this.load();
  }

  /** Every category is already loaded, so following only changes what counts. */
  protected toggleFollowed(category: string): void {
    this.sellSignals.toggleFollowed(category);
  }

  protected isFollowed(category: string): boolean {
    return this.followed().has(category);
  }

  protected select(category: string): void {
    this.picked.set(category);
    // Always open on Removed: "nothing removed" is the answer this page exists for.
    this.tab.set('removed');
    this.search.set('');
    this.page.set(1);
  }

  protected setTab(tab: SignalTab): void {
    this.tab.set(tab);
    this.search.set('');
    this.page.set(1);
  }

  protected onSearch(value: string): void {
    this.search.set(value);
    this.page.set(1);
  }

  protected removedCount(result: CategoryChangesResult): number {
    return result.changes?.removed.length ?? 0;
  }

  protected addedCount(result: CategoryChangesResult): number {
    return result.changes?.added.length ?? 0;
  }

  /** A category has history when a run id exists. */
  protected hasHistory(result: CategoryChangesResult): boolean {
    return result.changes?.run_id !== null && result.changes?.run_id !== undefined;
  }

  protected hasChanges(result: CategoryChangesResult): boolean {
    return this.removedCount(result) + this.addedCount(result) > 0;
  }

  protected toggleHideEmpty(): void {
    this.hideEmpty.update((value) => !value);
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }
  return 'Unable to load sell signals. Please try again.';
}

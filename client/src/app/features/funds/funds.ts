import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { ApiService } from '../../core/api';
import { DataRefreshService } from '../../core/data-refresh';
import { formatTimestamp, parseBackendTimestamp } from '../../core/format-timestamp';
import { Fund } from '../../core/models/fund';
import { LoadState } from '../../core/models/load-state';
import { Pager, firstItemNumber, pageSlice } from '../../shared/pager/pager';
import { CrisilSource } from './crisil-source';

/** A fund is "stale" when it has never been scraped or is older than the daily cron window. */
export const STALE_AFTER_MS = 26 * 60 * 60 * 1000;

type FundSort = 'name' | 'last_scraped' | 'crisil_rank';

/** CRISIL filter: any, ranked/unranked, or one rank ("1".."5"). */
export type RankFilter = 'any' | 'ranked' | 'unranked' | '1' | '2' | '3' | '4' | '5';
export type StatusFilter = 'any' | 'fresh' | 'stale';

@Component({
  selector: 'app-funds',
  imports: [RouterLink, CrisilSource, Pager],
  templateUrl: './funds.html',
  styleUrl: './funds.scss',
})
export class Funds implements OnInit {
  private readonly api = inject(ApiService);
  private readonly dataRefresh = inject(DataRefreshService);

  protected readonly timestamp = formatTimestamp;

  protected readonly state = signal<LoadState>('idle');
  protected readonly funds = signal<Fund[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly categoryFilter = signal('all');
  protected readonly search = signal('');
  protected readonly rankFilter = signal<RankFilter>('any');
  protected readonly statusFilter = signal<StatusFilter>('any');
  protected readonly page = signal(1);
  protected readonly pageSize = signal(25);
  protected readonly rankOptions = ['1', '2', '3', '4', '5'] as const;
  protected readonly sortKey = signal<FundSort>('name');
  protected readonly sortDir = signal<'asc' | 'desc'>('asc');

  protected readonly categories = computed(() => {
    const seen = new Set<string>();
    for (const fund of this.funds()) {
      if (fund.category) {
        seen.add(fund.category);
      }
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  });

  /** True when any filter narrows the list, so "Clear filters" is offered. */
  protected readonly filtering = computed(
    () =>
      this.categoryFilter() !== 'all' ||
      this.search().trim() !== '' ||
      this.rankFilter() !== 'any' ||
      this.statusFilter() !== 'any',
  );

  /** Filtered and sorted funds (all pages). */
  protected readonly visibleFunds = computed(() => {
    const category = this.categoryFilter();
    const needle = this.search().trim().toLowerCase();
    const rank = this.rankFilter();
    const status = this.statusFilter();
    const filtered = this.funds().filter(
      (fund) =>
        (category === 'all' || fund.category === category) &&
        (needle === '' || fund.name.toLowerCase().includes(needle)) &&
        matchesRank(fund, rank) &&
        (status === 'any' || this.needsRefresh(fund) === (status === 'stale')),
    );

    const direction = this.sortDir() === 'asc' ? 1 : -1;
    const key = this.sortKey();
    if (key === 'crisil_rank') {
      // Unranked funds always sink to the bottom, whichever direction.
      return [...filtered].sort((a, b) => {
        if (a.crisil_rank === null || b.crisil_rank === null) {
          return (a.crisil_rank === null ? 1 : 0) - (b.crisil_rank === null ? 1 : 0);
        }
        return (a.crisil_rank - b.crisil_rank) * direction || a.name.localeCompare(b.name);
      });
    }
    return [...filtered].sort((a, b) => {
      const left = key === 'name' ? a.name.toLowerCase() : (a.last_scraped_at ?? '');
      const right = key === 'name' ? b.name.toLowerCase() : (b.last_scraped_at ?? '');
      return left.localeCompare(right) * direction;
    });
  });

  /** The funds on the current page. */
  protected readonly pagedFunds = computed(() =>
    pageSlice(this.visibleFunds(), this.page(), this.pageSize()),
  );
  protected readonly firstNumber = computed(() => firstItemNumber(this.page(), this.pageSize()));

  protected readonly neverScrapedCount = computed(
    () => this.funds().filter((fund) => fund.last_scraped_at === null).length,
  );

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
    this.api.getFunds().subscribe({
      next: (funds) => {
        this.funds.set(funds);
        this.state.set(funds.length === 0 ? 'empty' : 'success');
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

  protected onFilter(value: string): void {
    this.categoryFilter.set(value);
    this.page.set(1);
  }

  protected onSearch(value: string): void {
    this.search.set(value);
    this.page.set(1);
  }

  protected onRankFilter(value: string): void {
    this.rankFilter.set(value as RankFilter);
    this.page.set(1);
  }

  protected onStatusFilter(value: string): void {
    this.statusFilter.set(value as StatusFilter);
    this.page.set(1);
  }

  protected clearFilters(): void {
    this.categoryFilter.set('all');
    this.search.set('');
    this.rankFilter.set('any');
    this.statusFilter.set('any');
    this.page.set(1);
  }

  protected setSort(key: FundSort): void {
    if (this.sortKey() === key) {
      this.sortDir.set(this.sortDir() === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortKey.set(key);
      this.sortDir.set('asc');
    }
  }

  protected readonly rankedCount = computed(
    () => this.funds().filter((fund) => fund.crisil_rank !== null).length,
  );

  /** CRISIL ranks 1–2 read as good, 4–5 as weak, 3 as average. */
  protected rankClass(rank: number): string {
    if (rank <= 2) {
      return 'badge badge--buy';
    }
    return rank >= 4 ? 'badge badge--sell' : 'badge badge--muted';
  }

  protected rankTitle(fund: Fund): string {
    const date = fund.crisil_rank_date ? ` as of ${fund.crisil_rank_date}` : '';
    const how = fund.crisil_match === 'manual' ? ' (mapped manually)' : '';
    return `CRISIL Fund Rank ${fund.crisil_rank}${date}${how}`;
  }

  /** Flags funds whose `last_scraped_at` is missing or older than the daily cron window. */
  protected needsRefresh(fund: Fund): boolean {
    const scrapedAt = parseBackendTimestamp(fund.last_scraped_at);
    if (scrapedAt === null) {
      return true;
    }
    return Date.now() - scrapedAt.getTime() > STALE_AFTER_MS;
  }

  protected refreshLabel(fund: Fund): string {
    if (fund.last_scraped_at === null) {
      return 'Never scraped';
    }
    return this.needsRefresh(fund) ? 'Needs refresh' : 'Up to date';
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }
  return 'Unable to load tracked funds. Please try again.';
}

function matchesRank(fund: Fund, filter: RankFilter): boolean {
  switch (filter) {
    case 'any':
      return true;
    case 'ranked':
      return fund.crisil_rank !== null;
    case 'unranked':
      return fund.crisil_rank === null;
    default:
      return fund.crisil_rank === Number(filter);
  }
}

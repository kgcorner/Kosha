import { Component, computed, input, model } from '@angular/core';

/** Items on one page (1-based `page`). */
export function pageSlice<T>(items: readonly T[], page: number, pageSize: number): T[] {
  const start = (Math.max(1, page) - 1) * pageSize;
  return items.slice(start, start + pageSize);
}

/** Number of the first item on `page`, for numbering rows (1-based). */
export function firstItemNumber(page: number, pageSize: number): number {
  return (Math.max(1, page) - 1) * pageSize + 1;
}

/**
 * Footer for a client-side list: "Showing 26–50 of 476 funds", a rows-per-page
 * selector and previous/next. Two-way binds `page` and `pageSize`; changing the
 * page size returns to page 1. Owners reset `page` to 1 when filters change.
 */
@Component({
  selector: 'app-pager',
  templateUrl: './pager.html',
  styleUrl: './pager.scss',
})
export class Pager {
  readonly total = input.required<number>();
  /** Plural noun for the count, e.g. "funds". */
  readonly noun = input('items');
  readonly pageSizes = input<number[]>([10, 25, 50, 100]);
  readonly page = model(1);
  readonly pageSize = model(25);

  protected readonly pageCount = computed(() =>
    Math.max(1, Math.ceil(this.total() / this.pageSize())),
  );
  /** The current page, kept in range when the list shrinks. */
  protected readonly current = computed(() => Math.min(Math.max(1, this.page()), this.pageCount()));
  protected readonly first = computed(() =>
    this.total() === 0 ? 0 : firstItemNumber(this.current(), this.pageSize()),
  );
  protected readonly last = computed(() =>
    Math.min(this.total(), this.current() * this.pageSize()),
  );

  protected go(page: number): void {
    this.page.set(Math.min(Math.max(1, page), this.pageCount()));
  }

  protected changeSize(value: string): void {
    this.pageSize.set(Number(value));
    this.page.set(1);
  }
}

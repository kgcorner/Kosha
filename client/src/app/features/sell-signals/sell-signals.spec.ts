import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { errorInterceptor } from '../../core/error.interceptor';
import { FOLLOWED_CATEGORIES_STORAGE_KEY } from '../../core/sell-signals';
import { SellSignals } from './sell-signals';

const FALLBACK_CATEGORIES = [
  'Mid Cap',
  'Large Cap',
  'Small Cap',
  'ELSS',
  'Thematic',
  'Value Oriented',
  'Flexi Cap',
];

function changes(category: string, removed: string[], added = '') {
  return {
    category,
    run_id: 4,
    run_at: '2026-10-15 06:00:00',
    removed: removed.map((name, index) => ({ stock_id: index + 1, name })),
    added: added ? [{ stock_id: 99, name: added }] : [],
  };
}

function emptyChanges(category: string) {
  return { category, run_id: null, run_at: null, removed: [], added: [] };
}

function fund(id: number, category: string) {
  return {
    id,
    name: `Fund ${id}`,
    url: `https://groww.in/mutual-funds/fund-${id}`,
    category,
    last_scraped_at: null,
  };
}

describe('SellSignals', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SellSignals],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([errorInterceptor])),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      localStorage.clear();
      TestBed.resetTestingModule();
    }
  });

  /** Create the component and answer the funds-derived category loads. */
  function create(answers: Record<string, object>) {
    const fixture = TestBed.createComponent(SellSignals);
    fixture.detectChanges();

    const categories = Object.keys(answers);
    http
      .expectOne('/api/funds')
      .flush(categories.map((category, index) => fund(index + 1, category)));

    for (const category of categories) {
      http
        .expectOne(`/api/categories/${encodeURIComponent(category)}/changes`)
        .flush(answers[category]);
    }
    fixture.detectChanges();
    return fixture;
  }

  function body(fixture: { nativeElement: unknown }): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  function host(fixture: { nativeElement: unknown }): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function categoryNames(fixture: { nativeElement: unknown }): string[] {
    return [...host(fixture).querySelectorAll('.category__name')].map(
      (el) => el.textContent?.trim() ?? '',
    );
  }

  function stockNames(fixture: { nativeElement: unknown }): string[] {
    return [...host(fixture).querySelectorAll('.detail tbody .stock-link')].map(
      (el) => el.textContent?.trim() ?? '',
    );
  }

  function click(
    fixture: { nativeElement: unknown; detectChanges(): void },
    selector: string,
    text: string,
  ) {
    const target = [...host(fixture).querySelectorAll<HTMLElement>(selector)].find((el) =>
      el.textContent?.includes(text),
    );
    if (!target) {
      throw new Error(`No ${selector} containing "${text}"`);
    }
    target.click();
    fixture.detectChanges();
  }

  it('lists every discovered category with its removed and added counts', () => {
    const fixture = create({
      'Flexi Cap': changes('Flexi Cap', ['Wipro'], 'TCS'),
      'Large Cap': changes('Large Cap', []),
    });

    expect(categoryNames(fixture)).toEqual(['Flexi Cap', 'Large Cap']);
    const flexi = host(fixture).querySelector('.category') as HTMLElement;
    expect(flexi.querySelector('[aria-label="1 removed"]')).not.toBeNull();
    expect(flexi.querySelector('[aria-label="1 added"]')).not.toBeNull();
  });

  it('opens the followed category with the most removals, on the Removed tab', () => {
    const fixture = create({
      'Flexi Cap': changes('Flexi Cap', []),
      'Large Cap': changes('Large Cap', ['Infosys']),
    });

    expect(host(fixture).querySelector('.detail__title')?.textContent?.trim()).toBe('Large Cap');
    expect(stockNames(fixture)).toEqual(['Infosys']);
    expect(body(fixture)).toContain('consider selling');
    const link = host(fixture).querySelector('.detail tbody a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/stock/1');
  });

  it('shows one category at a time and switches on click', () => {
    const fixture = create({
      'Flexi Cap': changes('Flexi Cap', ['Wipro']),
      'Large Cap': changes('Large Cap', ['Infosys', 'SBI']),
    });
    expect(stockNames(fixture)).toEqual(['Infosys', 'SBI']);

    click(fixture, '.category__pick', 'Flexi Cap');
    expect(host(fixture).querySelector('.detail__title')?.textContent?.trim()).toBe('Flexi Cap');
    expect(stockNames(fixture)).toEqual(['Wipro']);
  });

  it('hides excluded parser junk from sell signals and totals', () => {
    const fixture = create({
      'Large Cap': changes('Large Cap', ['Net Payables', 'Infosys', 'Repo'], 'Repo'),
    });

    const text = body(fixture);
    expect(text).toContain('Infosys');
    expect(text).not.toContain('Net Payables');
    expect(text).not.toContain('Repo');
    expect(text).toContain('1 removed');
    expect(text).not.toContain('1 added');
  });

  it('opens on Removed, and shows added stocks on the Added tab', () => {
    const fixture = create({
      'Flexi Cap': changes('Flexi Cap', ['Wipro']),
      'Large Cap': changes('Large Cap', [], 'TCS'),
    });

    click(fixture, '.category__pick', 'Large Cap');
    const selectedTab = host(fixture).querySelector('[role="tab"][aria-selected="true"]');
    expect(selectedTab?.textContent).toContain('Removed');
    expect(body(fixture)).toContain('Nothing was removed in the latest run.');

    click(fixture, '[role="tab"]', 'Added');
    expect(stockNames(fixture)).toEqual(['TCS']);
    expect(body(fixture)).toContain('For information only');
  });

  it('shows an empty-history message when the category has never run', () => {
    const fixture = create({
      'Large Cap': emptyChanges('Large Cap'),
    });

    expect(body(fixture)).toContain('No changes recorded for this category');
  });

  it('summarises the totals across followed categories', () => {
    const fixture = create({
      'Flexi Cap': changes('Flexi Cap', ['Wipro'], 'TCS'),
      'Large Cap': changes('Large Cap', ['Infosys', 'SBI']),
    });

    const text = body(fixture);
    expect(text).toContain('3 removed');
    expect(text).toContain('1 added');
    expect(text).toContain('Following 2 of 2 categories');
  });

  it('isolates a single category failure without blanking the page', () => {
    const fixture = TestBed.createComponent(SellSignals);
    fixture.detectChanges();
    http.expectOne('/api/funds').flush([fund(1, 'Large Cap'), fund(2, 'Flexi Cap')]);
    http.expectOne('/api/categories/Flexi%20Cap/changes').flush(changes('Flexi Cap', []));
    http
      .expectOne('/api/categories/Large%20Cap/changes')
      .flush({ error: 'Category lookup failed' }, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();

    expect(categoryNames(fixture)).toEqual(['Flexi Cap', 'Large Cap']);
    click(fixture, '.category__pick', 'Large Cap');
    expect(body(fixture)).toContain('Category lookup failed');
  });

  it('keeps an unfollowed category visible so it can be followed again', () => {
    const fixture = create({
      'Flexi Cap': changes('Flexi Cap', []),
      'Large Cap': changes('Large Cap', ['Infosys']),
    });

    click(fixture, 'button.follow', 'Following'); // first listed: Flexi Cap
    click(fixture, '.category', 'Large Cap');
    (
      host(fixture).querySelector('button[aria-label="Unfollow Large Cap"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    // No new requests: every category is already loaded.
    expect(categoryNames(fixture)).toEqual(['Flexi Cap', 'Large Cap']);
    expect(body(fixture)).toContain('0 removed');
    expect(body(fixture)).toContain('Following 0 of 2 categories');
    expect(JSON.parse(localStorage.getItem(FOLLOWED_CATEGORIES_STORAGE_KEY) ?? 'null')).toEqual([]);

    click(fixture, '.category__pick', 'Large Cap');
    expect(body(fixture)).toContain('Not followed');
    click(fixture, '.detail button', 'Follow Large Cap');

    expect(body(fixture)).toContain('1 removed');
    expect(JSON.parse(localStorage.getItem(FOLLOWED_CATEGORIES_STORAGE_KEY) ?? 'null')).toEqual([
      'Large Cap',
    ]);
  });

  it('lists every category even when the user follows none', () => {
    localStorage.setItem(FOLLOWED_CATEGORIES_STORAGE_KEY, '[]');
    const fixture = create({
      'Large Cap': changes('Large Cap', ['Infosys']),
    });

    expect(categoryNames(fixture)).toEqual(['Large Cap']);
    expect(host(fixture).querySelector('button[aria-label="Follow Large Cap"]')).not.toBeNull();
    expect(body(fixture)).toContain('0 removed');
  });

  it('numbers, pages and searches a long list', () => {
    const names = Array.from(
      { length: 30 },
      (_, index) => `Stock ${String(index + 1).padStart(2, '0')}`,
    );
    const fixture = create({ 'Large Cap': changes('Large Cap', names) });

    expect(stockNames(fixture).length).toBe(25);
    expect(body(fixture)).toContain('Showing 1–25 of 30 stocks');

    (host(fixture).querySelector('button[aria-label="Next page"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host(fixture).querySelector('.detail tbody .row-num')?.textContent?.trim()).toBe('26');

    const search = host(fixture).querySelector('.detail input[type="search"]') as HTMLInputElement;
    search.value = 'stock 07';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(stockNames(fixture)).toEqual(['Stock 07']);
  });

  it('falls back to the canonical seven categories when no funds are tracked', () => {
    const fixture = TestBed.createComponent(SellSignals);
    fixture.detectChanges();
    http.expectOne('/api/funds').flush([]);

    for (const category of FALLBACK_CATEGORIES) {
      http
        .expectOne(`/api/categories/${encodeURIComponent(category)}/changes`)
        .flush(changes(category, []));
    }
    fixture.detectChanges();

    expect(categoryNames(fixture)).toContain('Mid Cap');
    expect(categoryNames(fixture)).toContain('Value Oriented');
  });

  it('falls back to the static categories when category discovery fails', () => {
    const fixture = TestBed.createComponent(SellSignals);
    fixture.detectChanges();
    http
      .expectOne('/api/funds')
      .flush({ error: 'Funds unavailable' }, { status: 500, statusText: 'Server Error' });

    for (const category of FALLBACK_CATEGORIES) {
      http
        .expectOne(`/api/categories/${encodeURIComponent(category)}/changes`)
        .flush(changes(category, []));
    }
    fixture.detectChanges();

    expect(categoryNames(fixture)).toContain('Large Cap');
  });
});

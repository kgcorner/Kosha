import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { errorInterceptor } from '../../core/error.interceptor';
import { Fund } from '../../core/models/fund';
import { Funds } from './funds';

function fund(partial: Partial<Fund>): Fund {
  return {
    id: 1,
    name: 'Axis Bluechip Fund',
    category: 'Large Cap',
    url: 'https://groww.in/mutual-funds/axis-bluechip-fund',
    last_scraped_at: '2026-10-15 06:00:00',
    crisil_rank: null,
    crisil_rank_date: null,
    crisil_match: null,
    ...partial,
  };
}

describe('Funds', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [Funds],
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
      // The CRISIL source panel loads its own status; covered in crisil-source.spec.ts.
      http.match('/api/ratings/crisil');
      http.verify();
    } finally {
      localStorage.clear();
      TestBed.resetTestingModule();
    }
  });

  function createWithFunds(funds: Fund[]) {
    const fixture = TestBed.createComponent(Funds);
    fixture.detectChanges();
    http.expectOne('/api/funds').flush(funds);
    fixture.detectChanges();
    return fixture;
  }

  it('renders a row per fund', () => {
    const fixture = createWithFunds([
      fund({ id: 1, name: 'Axis Bluechip Fund' }),
      fund({ id: 2, name: 'HDFC Flexi Cap Fund', category: 'Flexi Cap' }),
    ]);
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Axis Bluechip Fund');
    expect(text).toContain('HDFC Flexi Cap Fund');
  });

  it('shows the empty state when there are no funds', () => {
    const fixture = createWithFunds([]);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No funds tracked yet');
  });

  it('shows an error message when the request fails', () => {
    const fixture = TestBed.createComponent(Funds);
    fixture.detectChanges();
    http
      .expectOne('/api/funds')
      .flush({ error: 'Funds table missing' }, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Funds table missing');
  });

  it('flags a fund that has never been scraped', () => {
    const fixture = createWithFunds([fund({ last_scraped_at: null })]);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Never scraped');
  });

  it('flags a fund scraped beyond the 26-hour freshness window', () => {
    const fixture = createWithFunds([fund({ last_scraped_at: '2000-01-01 00:00:00' })]);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Needs refresh');
  });

  it('marks a recently scraped fund as up to date', () => {
    // Backend timestamps are UTC (SQLite CURRENT_TIMESTAMP).
    const recent = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const fixture = createWithFunds([fund({ last_scraped_at: recent })]);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Up to date');
  });

  it('renders a safe external link with rel="noopener noreferrer"', () => {
    const fixture = createWithFunds([fund({ url: 'https://groww.in/mutual-funds/axis' })]);
    const link = (fixture.nativeElement as HTMLElement).querySelector(
      'a[href^="https://groww.in"]',
    );

    expect(link).not.toBeNull();
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(link?.getAttribute('rel')).toContain('noreferrer');
  });

  it('filters funds by category', () => {
    const fixture = createWithFunds([
      fund({ id: 1, name: 'Axis Bluechip Fund', category: 'Large Cap' }),
      fund({ id: 2, name: 'HDFC Flexi Cap Fund', category: 'Flexi Cap' }),
    ]);

    const select = (fixture.nativeElement as HTMLElement).querySelector(
      'select',
    ) as HTMLSelectElement;
    select.value = 'Flexi Cap';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('HDFC Flexi Cap Fund');
    expect(text).not.toContain('Axis Bluechip Fund');
  });

  it('shows the CRISIL rank with its date, and a dash when unranked', () => {
    const fixture = createWithFunds([
      fund({
        id: 1,
        name: 'Axis Bluechip Fund',
        crisil_rank: 2,
        crisil_rank_date: '2026-09-30',
        crisil_match: 'auto',
      }),
      fund({ id: 2, name: 'HDFC Flexi Cap Fund' }),
    ]);

    const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr');
    const badge = rows[0].querySelector('.badge--buy') as HTMLElement;
    expect(badge.textContent?.trim()).toBe('2');
    expect(badge.getAttribute('title')).toContain('2026-09-30');
    expect(rows[1].textContent).toContain('—');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'CRISIL rank (1 = best) for 1 of 2',
    );
  });

  it('sorts by CRISIL rank with unranked funds last', () => {
    const fixture = createWithFunds([
      fund({ id: 1, name: 'A Fund', crisil_rank: null }),
      fund({ id: 2, name: 'B Fund', crisil_rank: 4 }),
      fund({ id: 3, name: 'C Fund', crisil_rank: 1 }),
    ]);
    const host = fixture.nativeElement as HTMLElement;
    const sortButton = [...host.querySelectorAll('button.sort')].find((button) =>
      button.textContent?.includes('CRISIL rank'),
    ) as HTMLButtonElement;
    const names = () =>
      [...host.querySelectorAll('tbody tr td.fund-name')].map((cell) => cell.textContent?.trim());

    sortButton.click();
    fixture.detectChanges();
    expect(names()).toEqual(['C Fund', 'B Fund', 'A Fund']);

    sortButton.click();
    fixture.detectChanges();
    expect(names()).toEqual(['B Fund', 'C Fund', 'A Fund']);
  });

  function select(
    host: HTMLElement,
    label: string,
    value: string,
    fixture: { detectChanges(): void },
  ) {
    const field = [...host.querySelectorAll('label.field')].find((el) =>
      el.querySelector('.field__label')?.textContent?.includes(label),
    );
    const control = field?.querySelector('select, input') as HTMLSelectElement | HTMLInputElement;
    control.value = value;
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input'));
    fixture.detectChanges();
  }

  const names = (host: HTMLElement) =>
    [...host.querySelectorAll('tbody tr td.fund-name')].map((cell) => cell.textContent?.trim());

  it('pages long lists with numbered rows and a count', () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      fund({ id: index + 1, name: `Fund ${String(index + 1).padStart(2, '0')}` }),
    );
    const fixture = createWithFunds(many);
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelectorAll('tbody tr').length).toBe(25);
    expect(host.textContent).toContain('Showing 1–25 of 30 funds');

    (host.querySelector('button[aria-label="Next page"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const firstRow = host.querySelector('tbody tr') as HTMLElement;
    expect(firstRow.querySelector('.row-num')?.textContent?.trim()).toBe('26');
    expect(names(host)[0]).toBe('Fund 26');
    expect(host.textContent).toContain('Showing 26–30 of 30 funds');
  });

  it('filters by name, CRISIL rank and status, and clears the filters', () => {
    const fixture = createWithFunds([
      fund({
        id: 1,
        name: 'Axis Small Cap Fund',
        crisil_rank: 1,
        crisil_rank_date: '2026-09-30',
        crisil_match: 'auto',
      }),
      fund({
        id: 2,
        name: 'HDFC Small Cap Fund',
        crisil_rank: 4,
        crisil_rank_date: '2026-09-30',
        crisil_match: 'auto',
      }),
      fund({ id: 3, name: 'Quant Thematic Fund', last_scraped_at: null }),
    ]);
    const host = fixture.nativeElement as HTMLElement;

    select(host, 'Search', 'small', fixture);
    expect(names(host)).toEqual(['Axis Small Cap Fund', 'HDFC Small Cap Fund']);

    select(host, 'CRISIL rank', '4', fixture);
    expect(names(host)).toEqual(['HDFC Small Cap Fund']);

    (
      [...host.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Clear filters'),
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(names(host).length).toBe(3);

    select(host, 'CRISIL rank', 'unranked', fixture);
    expect(names(host)).toEqual(['Quant Thematic Fund']);

    select(host, 'CRISIL rank', 'any', fixture);
    select(host, 'Status', 'stale', fixture);
    expect(names(host)).toContain('Quant Thematic Fund');

    select(host, 'Search', 'nothing like this', fixture);
    expect(host.textContent).toContain('No funds match these filters');
  });
});

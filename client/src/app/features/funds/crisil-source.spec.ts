import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { errorInterceptor } from '../../core/error.interceptor';
import { CrisilReport, CrisilSource as CrisilSourceState } from '../../core/models/crisil';
import { CrisilSource } from './crisil-source';

const DEFAULT_URL = 'https://intelligence.crisil.com/x/mf_rating.mfRating.json';

function source(partial: Partial<CrisilSourceState> = {}): CrisilSourceState {
  return {
    url: DEFAULT_URL,
    default_url: DEFAULT_URL,
    url_is_default: true,
    state: 'ok',
    error_kind: null,
    error: null,
    needs_attention: false,
    last_attempt_at: '2026-12-08T02:00:00.000Z',
    last_success_at: '2026-12-08T02:00:00.000Z',
    last_upload_at: null,
    fetch_cron: '30 7 * * 1',
    ...partial,
  };
}

function report(partial: Partial<CrisilReport> = {}, sourcePartial: Partial<CrisilSourceState> = {}): CrisilReport {
  return {
    rankings: 306,
    rank_dates: ['2026-09-30'],
    funds: 476,
    matched: 120,
    unmatched: [],
    low_confidence: [],
    near_misses: [],
    unused_rankings: [],
    min_score: 0.85,
    source: source(sourcePartial),
    ...partial,
  };
}

describe('CrisilSource', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CrisilSource],
      providers: [provideHttpClient(withInterceptors([errorInterceptor])), provideHttpClientTesting()],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  function create(initial: CrisilReport) {
    const fixture = TestBed.createComponent(CrisilSource);
    fixture.detectChanges();
    http.expectOne('/api/ratings/crisil').flush(initial);
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
  }

  it('shows the status without a warning when the URL works', () => {
    const { host } = create(report());
    expect(host.textContent).toContain('306 ranking(s)');
    expect(host.textContent).toContain('as of 2026-09-30');
    expect(host.textContent).toContain('120 of 476 fund(s) matched');
    expect(host.querySelector('.crisil__alert')).toBeNull();
    expect((host.querySelector('details') as HTMLDetailsElement).open).toBe(false);
  });

  it('warns that the URL changed and opens the fix form', () => {
    const { host } = create(
      report({}, { state: 'error', error_kind: 'url_changed', error: 'CRISIL returned HTTP 404', needs_attention: true }),
    );
    const alert = host.querySelector('.crisil__alert') as HTMLElement;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain("CRISIL's ranking URL has changed");
    expect(alert.textContent).toContain('CRISIL returned HTTP 404');
    expect(alert.textContent).toContain('last successful fetch');
    expect((host.querySelector('details') as HTMLDetailsElement).open).toBe(true);
  });

  it('names a format change separately and keeps temporary failures low-key', () => {
    let { host } = create(
      report({}, { state: 'error', error_kind: 'format_changed', error: 'no docs array', needs_attention: true }),
    );
    expect(host.textContent).toContain('no longer returns the expected data');
    TestBed.resetTestingModule();

    TestBed.configureTestingModule({
      imports: [CrisilSource],
      providers: [provideHttpClient(withInterceptors([errorInterceptor])), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    ({ host } = create(report({}, { state: 'error', error_kind: 'unavailable', error: 'HTTP 503' })));
    expect(host.querySelector('.crisil__alert')).toBeNull();
    expect(host.textContent).toContain('usually temporary');
  });

  it('tests and saves a new URL, then clears the warning and notifies the page', () => {
    const { fixture, host } = create(
      report({}, { state: 'error', error_kind: 'url_changed', error: 'HTTP 404', needs_attention: true }),
    );
    let updated = 0;
    fixture.componentInstance.updated.subscribe(() => updated++);

    const input = host.querySelector('input[type="url"]') as HTMLInputElement;
    input.value = 'https://intelligence.crisil.com/new/mf_rating.mfRating.json';
    input.dispatchEvent(new Event('input'));
    (host.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));

    const request = http.expectOne('/api/ratings/crisil/fetch');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ url: 'https://intelligence.crisil.com/new/mf_rating.mfRating.json' });
    request.flush(report({}, { url: 'https://intelligence.crisil.com/new/mf_rating.mfRating.json', url_is_default: false }));
    fixture.detectChanges();

    expect(updated).toBe(1);
    expect(host.querySelector('.crisil__alert')).toBeNull();
    expect(host.textContent).toContain('(replaces the default)');
    expect(host.querySelector('.crisil__message')?.textContent).toContain('Fetched 306 CRISIL ranking(s)');
  });

  it('says a rejected URL was not saved and reloads the status', () => {
    const { fixture, host } = create(report());
    const input = host.querySelector('input[type="url"]') as HTMLInputElement;
    input.value = 'https://example.com/page.html';
    input.dispatchEvent(new Event('input'));
    (host.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));

    http
      .expectOne('/api/ratings/crisil/fetch')
      .flush({ error: 'CRISIL did not return JSON', kind: 'url_changed' }, { status: 502, statusText: 'Bad Gateway' });
    http.expectOne('/api/ratings/crisil').flush(report());
    fixture.detectChanges();

    const message = host.querySelector('.crisil__message') as HTMLElement;
    expect(message.textContent).toContain("That URL didn't work, so it wasn't saved");
    expect(message.textContent).toContain('CRISIL did not return JSON');
  });

  it('Fetch now posts without a URL', () => {
    const { fixture, host } = create(report());
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Fetch now'))!;
    button.click();
    const request = http.expectOne('/api/ratings/crisil/fetch');
    expect(request.request.body).toEqual({});
    request.flush(report());
    fixture.detectChanges();
  });

  it('uploads a JSON file in the endpoint format', async () => {
    const { fixture, host } = create(report());
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    const payload = { docs: [{ displayName: 'Axis Small Cap Fund', crisilCprRanking: '1', planName: 'Direct Plan' }], numFound: 1 };
    Object.defineProperty(input, 'files', {
      value: [new File([JSON.stringify(payload)], 'all.json', { type: 'application/json' })],
    });
    input.dispatchEvent(new Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const request = http.expectOne('/api/ratings/crisil/import');
    expect(request.request.body).toEqual(payload);
    request.flush(report({ rankings: 1 }));
    fixture.detectChanges();
    expect(host.querySelector('.crisil__message')?.textContent).toContain('Imported 1 CRISIL ranking(s)');
  });
});

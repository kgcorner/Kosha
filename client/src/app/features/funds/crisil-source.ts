import { Component, OnInit, computed, inject, output, signal } from '@angular/core';

import { ApiService } from '../../core/api';
import { formatTimestamp } from '../../core/format-timestamp';
import { CrisilPayload, CrisilReport } from '../../core/models/crisil';

/** CRISIL's public ranking page: where the user finds a new endpoint URL. */
export const CRISIL_RANKING_PAGE =
  'https://intelligence.crisil.com/en/homepage/what-we-do/research/investment-research-product/mutual-fund-research/mutual-fund-ranking.html';

/**
 * CRISIL rank source panel on the Funds page: shows when ranks were last
 * fetched, warns when CRISIL's endpoint URL has changed, and lets the user
 * paste a new URL (saved only if it returns the expected JSON) or upload the
 * JSON by hand as a fallback.
 */
@Component({
  selector: 'app-crisil-source',
  templateUrl: './crisil-source.html',
  styleUrl: './crisil-source.scss',
})
export class CrisilSource implements OnInit {
  private readonly api = inject(ApiService);

  /** Emitted after ranks change, so the fund table can reload. */
  readonly updated = output<void>();

  protected readonly rankingPage = CRISIL_RANKING_PAGE;
  protected readonly timestamp = formatTimestamp;

  protected readonly report = signal<CrisilReport | null>(null);
  protected readonly busy = signal<'fetch' | 'url' | 'upload' | null>(null);
  protected readonly message = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);
  protected readonly newUrl = signal('');

  protected readonly source = computed(() => this.report()?.source ?? null);
  protected readonly needsAttention = computed(() => this.source()?.needs_attention ?? false);
  protected readonly latestRankDate = computed(() => this.report()?.rank_dates.at(-1) ?? null);

  ngOnInit(): void {
    this.loadStatus();
  }

  protected loadStatus(): void {
    this.api.getCrisilReport().subscribe({
      next: (report) => this.report.set(report),
      // The panel is secondary: a status failure must not break the Funds page.
      error: () => this.report.set(null),
    });
  }

  protected fetchNow(): void {
    this.run('fetch', this.api.fetchCrisil());
  }

  protected saveUrl(): void {
    const url = this.newUrl().trim();
    if (!url) {
      this.message.set({ kind: 'error', text: 'Paste the new CRISIL URL first.' });
      return;
    }
    this.run('url', this.api.fetchCrisil(url), () => this.newUrl.set(''));
  }

  protected async upload(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) {
      return;
    }
    let payload: CrisilPayload;
    try {
      payload = JSON.parse(await file.text()) as CrisilPayload;
    } catch {
      this.message.set({ kind: 'error', text: `${file.name} is not valid JSON.` });
      return;
    }
    this.run('upload', this.api.importCrisil(payload));
  }

  private run(
    kind: 'fetch' | 'url' | 'upload',
    request: ReturnType<ApiService['fetchCrisil']>,
    onSuccess?: () => void,
  ): void {
    this.busy.set(kind);
    this.message.set(null);
    request.subscribe({
      next: (report) => {
        this.busy.set(null);
        this.report.set(report);
        onSuccess?.();
        const via = kind === 'upload' ? 'Imported' : 'Fetched';
        this.message.set({
          kind: 'ok',
          text: `${via} ${report.rankings} CRISIL ranking(s); ${report.matched} of ${report.funds} fund(s) matched.`,
        });
        this.updated.emit();
      },
      error: (error: unknown) => {
        this.busy.set(null);
        const text = error instanceof Error ? error.message : 'Request failed.';
        this.message.set({
          kind: 'error',
          text: kind === 'url' ? `That URL didn't work, so it wasn't saved: ${text}` : text,
        });
        // A failed scheduled-URL fetch changes the stored status (e.g. url_changed).
        this.loadStatus();
      },
    });
  }
}

import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { CategoryChanges } from './models/category-changes';
import { CrisilPayload, CrisilReport } from './models/crisil';
import { Fund } from './models/fund';
import { LeaderboardRow } from './models/leaderboard-row';
import { ScrapeJob } from './models/scrape-job';
import { StockAnalysis } from './models/stock-analysis';
import { StockDetail } from './models/stock-detail';
import { FundamentalsSectionName, StockFundamentals } from './models/stock-fundamentals';

/** Base path for the backend API. Relative so the dev proxy / reverse proxy owns the host. */
export const API_BASE_PATH = '/api';

export const LEADERBOARD_LIMIT_MIN = 1;
export const LEADERBOARD_LIMIT_MAX = 100;
export const LEADERBOARD_OFFSET_MAX = 1_000_000;

export interface LeaderboardQuery {
  limit?: number;
  offset?: number;
  /** Fund category to scope the ranking to, e.g. `"Small Cap"`. Omit for all funds. */
  category?: string;
  /** Ranking order: fund count (default), rated-only or rated+unrated weighted consensus. */
  sort?: LeaderboardSort;
}

export type LeaderboardSort = 'consensus' | 'rated' | 'weighted';

/**
 * Single HTTP gateway to the Stock Recommender backend. Every method returns a
 * cold `Observable<T>` and lets errors propagate (normalized by
 * `errorInterceptor`). Pagination values are clamped to the ranges the backend
 * accepts so a bad page state can never trigger a `400`.
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly basePath = API_BASE_PATH;

  getLeaderboard(query: LeaderboardQuery = {}): Observable<LeaderboardRow[]> {
    let params = new HttpParams()
      .set('limit', String(clamp(query.limit ?? 20, LEADERBOARD_LIMIT_MIN, LEADERBOARD_LIMIT_MAX)))
      .set('offset', String(clamp(query.offset ?? 0, 0, LEADERBOARD_OFFSET_MAX)));
    if (query.category) {
      params = params.set('category', query.category);
    }
    if (query.sort && query.sort !== 'consensus') {
      params = params.set('sort', query.sort);
    }
    return this.http.get<LeaderboardRow[]>(`${this.basePath}/stocks/leaderboard`, { params });
  }

  /** Everything the scrape stored about one stock (no external calls). */
  getStock(stockId: number): Observable<StockDetail> {
    return this.http.get<StockDetail>(`${this.basePath}/stocks/${stockId}`);
  }

  /**
   * Stock fundamentals. The backend calls its provider (Tapetide) at most once
   * per stock per section per day and serves stored data otherwise.
   */
  getFundamentals(
    stockId: number,
    sections?: FundamentalsSectionName[],
  ): Observable<StockFundamentals> {
    let params = new HttpParams();
    if (sections && sections.length > 0) {
      params = params.set('sections', sections.join(','));
    }
    return this.http.get<StockFundamentals>(`${this.basePath}/stocks/${stockId}/fundamentals`, {
      params,
    });
  }

  /**
   * AI verdict for one stock: BUY/IGNORE, or HOLD/SELL when `held` is true. The
   * backend caches it until its inputs change; `refresh` re-runs the model.
   */
  getAnalysis(
    stockId: number,
    options: { held?: boolean; refresh?: boolean } = {},
  ): Observable<StockAnalysis> {
    let params = new HttpParams().set('held', String(options.held ?? false));
    if (options.refresh) {
      params = params.set('refresh', 'true');
    }
    return this.http.get<StockAnalysis>(`${this.basePath}/stocks/${stockId}/analysis`, { params });
  }

  getFunds(): Observable<Fund[]> {
    return this.http.get<Fund[]>(`${this.basePath}/funds`);
  }

  /** CRISIL rank coverage plus the state of CRISIL's ranking endpoint. */
  getCrisilReport(): Observable<CrisilReport> {
    return this.http.get<CrisilReport>(`${this.basePath}/ratings/crisil`);
  }

  /**
   * Fetch ranks from CRISIL now. With `url`, try a new endpoint URL; the
   * backend saves it only if it returns the expected JSON format.
   */
  fetchCrisil(url?: string): Observable<CrisilReport> {
    return this.http.post<CrisilReport>(
      `${this.basePath}/ratings/crisil/fetch`,
      url ? { url } : {},
    );
  }

  /** Fallback: upload the endpoint's JSON (`{ docs: [...] }`) saved from the browser. */
  importCrisil(payload: CrisilPayload): Observable<CrisilReport> {
    return this.http.post<CrisilReport>(`${this.basePath}/ratings/crisil/import`, payload);
  }

  /** Distinct fund categories, ordered — drives the leaderboard's category filter. */
  getCategories(): Observable<string[]> {
    return this.http.get<string[]>(`${this.basePath}/categories`);
  }

  /** List recent scrape jobs, newest first. `limit` is clamped to 1–100. */
  listJobs(limit = 20): Observable<ScrapeJob[]> {
    const params = new HttpParams().set(
      'limit',
      String(clamp(limit, LEADERBOARD_LIMIT_MIN, LEADERBOARD_LIMIT_MAX)),
    );
    return this.http.get<ScrapeJob[]>(`${this.basePath}/jobs`, { params });
  }

  getJob(id: number): Observable<ScrapeJob> {
    return this.http.get<ScrapeJob>(`${this.basePath}/jobs/${id}`);
  }

  /** Start a scrape. The backend replies `202` immediately with the job record. */
  startScrape(): Observable<ScrapeJob> {
    return this.http.post<ScrapeJob>(`${this.basePath}/jobs/scrape`, null);
  }

  getCategoryChanges(category: string): Observable<CategoryChanges> {
    return this.http.get<CategoryChanges>(
      `${this.basePath}/categories/${encodeURIComponent(category)}/changes`,
    );
  }
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) {
    return min;
  }
  return Math.min(Math.max(Math.trunc(value), min), max);
}

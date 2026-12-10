/** Why the last fetch from CRISIL's ranking endpoint failed. */
export type CrisilFetchErrorKind = 'url_changed' | 'blocked' | 'format_changed' | 'unavailable';

/** State of CRISIL's ranking endpoint, from `GET /api/ratings/crisil` → `source`. */
export interface CrisilSource {
  /** URL in use: the saved replacement, or the configured default. */
  url: string;
  default_url: string;
  url_is_default: boolean;
  state: 'ok' | 'error' | 'never';
  error_kind: CrisilFetchErrorKind | null;
  error: string | null;
  /** True when the URL (or its data format) changed: the user must paste a new URL or upload JSON. */
  needs_attention: boolean;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_upload_at: string | null;
  fetch_cron: string | null;
}

export interface CrisilReport {
  rankings: number;
  rank_dates: string[];
  funds: number;
  matched: number;
  unmatched: { id: number; name: string; category: string | null }[];
  low_confidence: { fund_id: number; fund_name: string | null; matched_scheme: string; score: number }[];
  min_score: number;
  /** Unmatched funds with a similar CRISIL name (same fund house and category): likely renames. */
  near_misses: { fund_id: number; fund_name: string; category: string | null; closest_scheme: string; score: number }[];
  /** CRISIL rows that matched no tracked fund, index funds/ETFs excluded. */
  unused_rankings: { scheme: string; category: string | null; plan: string | null; rank: number }[];
  source: CrisilSource;
}

/** The endpoint's JSON format, which uploads must follow too. */
export interface CrisilPayload {
  docs: Record<string, unknown>[];
  numFound?: number;
}

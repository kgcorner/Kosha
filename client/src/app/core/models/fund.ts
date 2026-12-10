/**
 * A tracked mutual fund returned by `GET /api/funds`, ordered by `name`.
 */
export interface Fund {
  id: number;
  name: string;
  url: string;
  category: string | null;
  /** Backend UTC timestamp `"YYYY-MM-DD HH:MM:SS"`; `null` before the first scrape. */
  last_scraped_at: string | null;
  /** CRISIL Mutual Fund Ranking, 1 (best) to 5; `null` when unranked or not matched. */
  crisil_rank: number | null;
  /** Date of the CRISIL ranking, usually `"YYYY-MM-DD"` (quarter end). */
  crisil_rank_date: string | null;
  /** `"auto"` (name match) or `"manual"` (override file); `null` when unranked. */
  crisil_match: 'auto' | 'manual' | null;
}

/** Up to two decimals, trailing zeros dropped: 77 → "77", 8.25 → "8.25", 2.5 → "2.5". */
export function formatConsensusNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * Rating-weighted consensus as "rated (weighted)", e.g. `77 (233)`: rated funds
 * only, then including unrated funds. `—` when the backend didn't send it.
 */
export function formatWeightedConsensus(
  rated: number | null | undefined,
  weighted: number | null | undefined,
): string {
  if (rated === null || rated === undefined || weighted === null || weighted === undefined) {
    return '—';
  }
  return `${formatConsensusNumber(rated)} (${formatConsensusNumber(weighted)})`;
}

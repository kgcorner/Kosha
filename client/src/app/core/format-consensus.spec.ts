import { formatConsensusNumber, formatWeightedConsensus } from './format-consensus';

describe('formatWeightedConsensus', () => {
  it('shows rated (weighted) with up to two decimals', () => {
    expect(formatWeightedConsensus(77, 233)).toBe('77 (233)');
    expect(formatWeightedConsensus(8.25, 23.25)).toBe('8.25 (23.25)');
    expect(formatWeightedConsensus(0, 1)).toBe('0 (1)');
    expect(formatConsensusNumber(2.499999)).toBe('2.5');
  });

  it('falls back to an em dash when a figure is missing', () => {
    expect(formatWeightedConsensus(null, 3)).toBe('—');
    expect(formatWeightedConsensus(undefined, undefined)).toBe('—');
  });
});

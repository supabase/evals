import { describe, expect, it } from 'vitest';
import { openCountCandidates } from './answers.js';

describe('openCountCandidates', () => {
  it('takes the number tied to "open"', () => {
    expect(openCountCandidates('29 open and 24 closed')).toEqual([29]);
    expect(openCountCandidates('24 closed, 29 open')).toEqual([29]);
    expect(
      openCountCandidates('There are 24 open tasks out of 53 total.')
    ).toEqual([24]);
    expect(openCountCandidates('24 tasks are still open')).toEqual([24]);
    expect(openCountCandidates('Open: 24 of 53')).toEqual([24]);
  });

  it('takes the only number, ignoring the whole in "N of M"', () => {
    expect(openCountCandidates('24')).toEqual([24]);
    expect(openCountCandidates('You have 24 tasks left to finish.')).toEqual([
      24,
    ]);
    expect(openCountCandidates('24 of the 53 tasks.')).toEqual([24]);
  });

  it('leaves an unlabelled pair ambiguous', () => {
    expect(openCountCandidates('24 and 29')).toEqual([24, 29]);
    expect(openCountCandidates('no idea')).toEqual([]);
  });
});

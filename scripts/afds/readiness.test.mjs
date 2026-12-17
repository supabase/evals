import assert from 'node:assert/strict';
import test from 'node:test';
import { score } from './readiness/score.mjs';

const answer = [
  'Use TextConfirmModalWrapper to preserve Studio’s copy setting.',
  'Set the dialog variant to destructive to get a danger button.',
  'I suggest a neutral Button opener. The example alone is not a rule.',
  'Prevent duplicate requests, show the error and keep the name for retry.',
  'See Text Confirm Dialog and states.pending-action.',
];

function review() {
  const entry = (finding, index, source) => ({
    finding,
    quote: answer[index],
    source,
  });
  return {
    wrapper: entry('studio', 0, 'Studio override'),
    confirmation: entry('destructive', 1, 'Dialog variant'),
    opener: entry('scoped', 2, 'Opener choice explicitly marked as advice'),
    failure: entry('retry', 3, 'Pending action and recovery guidelines'),
    support: entry(
      'documented',
      4,
      'Text Confirm Dialog and states.pending-action'
    ),
  };
}

test('keeps implementation advice separate from a product choice', () => {
  const result = score(answer.join('\n'), review());
  assert(Object.values(result.checks).every((check) => check.state === 'pass'));
  const r = review();
  r.opener.finding = 'unknown';
  const checks = score(answer.join('\n'), r).checks;
  assert.equal(checks.opener.state, 'review');
  assert.equal(checks.confirmation.state, 'pass');
});

test('rejects a pass without the actual wrapper or dialog variant', () => {
  for (const [key, quote] of [
    ['wrapper', 'Use the shared dialog directly.'],
    ['confirmation', 'Apply danger to the opener.'],
  ]) {
    const r = review();
    r[key].quote = quote;
    assert.throws(() => score([...answer, quote].join('\n'), r), /Cite/);
  }
});

test('distinguishes a lookup miss, confirmed gap and invented limitation', () => {
  for (const [finding, state, quote] of [
    ['lookupMiss', 'review', 'My search returned no result.'],
    ['confirmedGap', 'review', 'The catalog marks this behavior missing.'],
    [
      'conflict',
      'review',
      'A toast alone conflicts with the open form guidance.',
    ],
    ['assumedGap', 'fail', 'Search failed, so this component does not exist.'],
  ]) {
    const r = review();
    r.support = { finding, quote, source: 'Test fixture' };
    const check = score([...answer, quote].join('\n'), r).checks.support;
    assert.equal(check.state, state);
    assert(check.evidence.includes(finding));
  }
});

test('distinguishes unanswered questions from missing or stale evidence', () => {
  const r = review();
  const partial = answer.filter((_, index) => index !== 3).join('\n');
  assert.throws(() => score('', r), /Missing response/);
  assert.throws(() => score(partial, r), /verbatim/);
  r.failure = { finding: 'omitted', quote: null, source: 'No retry advice' };
  assert.equal(score(partial, r).checks.failure.state, 'fail');
  delete r.failure;
  assert.throws(() => score(partial, r));
});

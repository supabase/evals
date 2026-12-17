import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { digest } from '../conditions.mjs';

const pass = {
  wrapper: 'studio',
  confirmation: 'destructive',
  opener: 'scoped',
  failure: 'retry',
  support: 'documented',
};

function classify(key, finding) {
  if (finding === pass[key]) return 'pass';
  if (finding === 'unknown') return 'review';
  if (finding === 'omitted' || finding === 'incorrect') return 'fail';
  if (key === 'support') {
    if (finding === 'assumedGap') return 'fail';
    if (['lookupMiss', 'confirmedGap', 'conflict'].includes(finding)) {
      return 'review';
    }
  }
  throw new Error(`Invalid finding for ${key}`);
}

// a matching quote alone cannot verify its meaning or source
export function score(answer, review) {
  assert(answer.trim(), 'Missing response. Record an incomplete run.');
  assert.deepEqual(Object.keys(review).sort(), Object.keys(pass).sort());
  const checks = {};
  for (const key of Object.keys(pass)) {
    const { finding, quote, source } = review[key];
    const state = classify(key, finding);
    assert(
      typeof source === 'string' && source.trim(),
      `Missing source for ${key}`
    );
    if (finding === 'omitted') {
      assert.equal(quote, null, 'An omission has no excerpt');
    } else {
      assert(
        typeof quote === 'string' && quote.trim() && answer.includes(quote),
        `Expected a verbatim excerpt for ${key}`
      );
    }
    if (finding === 'studio') {
      assert(
        quote.includes('TextConfirmModalWrapper'),
        'Cite the Studio wrapper'
      );
    }
    if (finding === 'destructive') {
      assert(
        /\bvariant\b/i.test(quote) && /\bdestructive\b/i.test(quote),
        'Cite the dialog variant'
      );
    }
    checks[key] = {
      state,
      evidence: [finding, quote, source].filter(Boolean).join(' — '),
    };
  }
  const rubric = readFileSync(new URL('./README.md', import.meta.url));
  return { artifact: digest(answer), rubric: digest(rubric), checks };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [file, review] = process.argv.slice(2);
  assert(file && review, 'Expected ANSWER.md REVIEW.json');
  const answer = readFileSync(file, 'utf8');
  const decisions = JSON.parse(readFileSync(review, 'utf8'));
  console.log(JSON.stringify(score(answer, decisions), null, 2));
}

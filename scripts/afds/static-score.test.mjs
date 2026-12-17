import assert from 'node:assert/strict';
import test from 'node:test';
import csv from '../../evals/afds/csv-picker/EVAL.ts';
import report from '../../evals/afds/service-health/EVAL.ts';
import { hasUtcTimeline } from '../../evals/afds/service-health/tests/update-time.ts';

for (const [name, score] of Object.entries({ csv, report })) {
  const run = (result) => score({ runVitest: async () => result });

  test(`${name} treats absent or empty reports as runner errors`, async () => {
    await assert.rejects(run({ ok: true, exitCode: 0 }), /did not run/);
    await assert.rejects(run({ passed: 0, failed: 0 }), /did not run/);
  });

  test(`${name} requires passing assertions and a successful exit`, async () => {
    const success = { passed: 2, failed: 0, ok: true, exitCode: 0 };
    assert.equal((await run(success)).passed, true);
    assert.equal((await run({ ...success, exitCode: 1 })).passed, false);
    assert.equal((await run({ ...success, ok: false })).passed, false);
    assert.equal((await run({ ...success, failed: 1 })).passed, false);
  });

  test(`${name} includes the reason an assertion failed without the stack`, async () => {
    const result = await run({
      passed: 0,
      failed: 1,
      ok: false,
      exitCode: 1,
      failures: ['Missing field\n    at private/path'],
    });
    assert.equal(result.passed, false);
    assert.equal(result.checks[0].passed, false);
    assert.match(result.checks[0].notes, /Missing field/);
    assert.doesNotMatch(result.checks[0].notes, /private\/path/);
  });
}

test('the time zone belongs to each event even when the report labels all times as UTC', () => {
  const start = 'All times in UTC. Started at 09:14.';
  assert.equal(hasUtcTimeline(start + ' 10:00 – Next update'), true);
  assert.equal(hasUtcTimeline(start + ' Next update at 10:00 PST'), false);
  assert.equal(
    hasUtcTimeline(start + ' Next update at 10:00 UTC-08:00'),
    false
  );
  assert.equal(hasUtcTimeline('Started 09:14 UTC. Next update 10:00'), false);
  assert.equal(hasUtcTimeline('Started 09:14Z. Next update 10:00Z'), true);
});

test('inline formatting can separate the hour and minutes without changing the schedule', () => {
  const started = 'Started at 09 : 14 UTC. Next update at ';
  assert.equal(hasUtcTimeline(started + '10 : 00 UTC'), true);
  assert.equal(hasUtcTimeline(started + '10 : 00 PST'), false);
  assert.equal(hasUtcTimeline(started + '10 : 01 UTC'), false);
});

test('chart durations after a UTC label do not change its time zone', () => {
  const report = (tick) =>
    `09:14 UTC ${tick} Recovering. Next incident update 10:00 UTC`;
  assert.equal(hasUtcTimeline(report('+12 min')), true);
  assert.equal(hasUtcTimeline(report('+12 minutes')), true);
  assert.equal(hasUtcTimeline(report('+12')), false);
  assert.equal(hasUtcTimeline(report('-03:00')), false);
  assert.equal(
    hasUtcTimeline('Started 09:14 UTC+12. Next update 10:00 UTC'),
    false
  );
});

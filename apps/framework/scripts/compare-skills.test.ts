import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallRecord } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import {
  armLabel,
  badness,
  classifyFailure,
  compare,
  computeRunMetrics,
  countHelpLookups,
  groupByLoading,
  rangesOverlap,
  renderReport,
  spread,
  toCsv,
  topicVerdict,
  worstRuns,
  type AnalyzedRun,
  type RunResult,
} from './compare-skills.js';

let clock = 1;
function shell(command: string, extra: Partial<ToolCallRecord> = {}) {
  return {
    tool: { kind: 'other', toolName: 'command_execution' },
    body: { command },
    name: 'shell',
    command,
    result: 'ok',
    ts: clock++,
    ...extra,
  } as ToolCallRecord;
}

function failing(command: string, error: string) {
  const call = shell(command, { error });
  delete call.result;
  return call;
}

function read(path: string, extra: Partial<ToolCallRecord> = {}) {
  return {
    tool: { kind: 'other', toolName: 'file_read' },
    body: { path },
    name: 'file_read',
    path,
    ts: clock++,
    ...extra,
  } as ToolCallRecord;
}

function write(path: string, content: string, name = 'file_write') {
  return {
    tool: { kind: 'other', toolName: name },
    body: { path, content },
    name,
    path,
    ts: clock++,
  } as ToolCallRecord;
}

function makeRun(
  toolCalls: ToolCallRecord[],
  overrides: Partial<RunResult> = {}
): RunResult {
  return {
    experiment: 'codex-gpt-6-luna-skills-b-cli',
    eval: 'build-database-005-apply-schema-change',
    run: 1,
    passed: true,
    toolCalls,
    toolCallCount: toolCalls.length,
    stepCount: 4,
    agentRunDurationMs: 1000,
    ...overrides,
  };
}

const noFiles = { skillFileChars: () => undefined };
const metrics = (calls: ToolCallRecord[], overrides: Partial<RunResult> = {}) =>
  computeRunMetrics(makeRun(calls, overrides), noFiles);

describe('effort and cost', () => {
  it('sums tokens across models and splits cached input', () => {
    const m = metrics([], {
      usage: [
        {
          model: 'a',
          inputTokens: 1000,
          cacheReadInputTokens: 600,
          cacheWriteInputTokens: 100,
          outputTokens: 50,
        },
        {
          model: 'b',
          inputTokens: 200,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 25,
        },
      ],
    });
    expect(m.inputTokens).toBe(1200);
    expect(m.uncachedInputTokens).toBe(600);
    expect(m.outputTokens).toBe(75);
    expect(m.totalTokens).toBe(1275);
    expect(m.costUsd).toBeUndefined();
  });

  it('passes through steps, tool calls and duration', () => {
    const m = metrics([shell('ls')], {
      stepCount: 7,
      toolCallCount: 9,
      agentRunDurationMs: 4321,
    });
    expect([m.stepCount, m.toolCallCount, m.agentRunDurationMs]).toEqual([
      7, 9, 4321,
    ]);
  });

  it('estimates skill content tokens from the characters of files read', () => {
    const m = computeRunMetrics(
      makeRun([
        read('/w/.agents/skills/supabase-cli/references/migrations.md'),
        read('/w/.agents/skills/supabase-cli/references/migrations.md'),
        shell('cat .agents/skills/supabase-cli/references/db-query.md'),
      ]),
      {
        skillFileChars: (skill, file) =>
          skill === 'supabase-cli' && file === 'references/migrations.md'
            ? 4000
            : file === 'references/db-query.md'
              ? 2000
              : undefined,
      }
    );
    expect(m.skillContentTokens).toBe(1500);
  });

  it('counts the result of a skill display call as skill content', () => {
    const m = metrics([
      shell('supabase skill display migrations', { result: 'x'.repeat(400) }),
    ]);
    expect(m.skillContentTokens).toBe(100);
  });
});

describe('discovery', () => {
  it('counts --help, -h and help lookups, including through npx and pipes', () => {
    expect(countHelpLookups('supabase db push --help')).toBe(1);
    expect(countHelpLookups('supabase start -h | head')).toBe(1);
    expect(countHelpLookups('supabase help migration')).toBe(1);
    expect(
      countHelpLookups('npx supabase@latest db --help && supabase db --help')
    ).toBe(2);
    expect(countHelpLookups('supabase db push')).toBe(0);
    expect(countHelpLookups("echo 'supabase db --help'")).toBe(0);
  });

  it('counts help lookups across calls', () => {
    const m = metrics([
      shell('supabase --help'),
      shell('supabase migration new --help'),
      shell('supabase migration new x'),
    ]);
    expect(m.helpLookups).toBe(2);
  });

  it('counts other lookups: bare supabase, CLI source reads, web and MCP docs', () => {
    const m = metrics([
      shell('supabase'),
      read('/repo/apps/cli/src/commands/db.ts'),
      shell('cat node_modules/supabase/README.md'),
      {
        tool: { kind: 'other', toolName: 'web_search' },
        body: { query: 'supabase cli' },
        name: 'web_search',
        ts: 0,
      } as ToolCallRecord,
      {
        tool: { kind: 'mcp', server: 'supabase', toolName: 'search_docs' },
        body: {},
        ts: 1,
      } as ToolCallRecord,
      shell('curl -s https://supabase.com/docs/guides/cli'),
      read('/work/app/index.ts'),
      shell('cat .agents/skills/supabase-cli/references/db-query.md'),
    ]);
    expect(m.otherLookups).toBe(6);
  });

  it('counts lookups before the first state-changing command', () => {
    const m = metrics([
      shell('supabase --help'),
      shell('supabase migration new --help'),
      shell('supabase status'),
      shell('supabase migration new add_table'),
      shell('supabase db push --help'),
    ]);
    expect(m.helpLookups).toBe(3);
    expect(m.lookupsBeforeFirstChange).toBe(2);
  });

  it('counts every lookup when no change command ran', () => {
    const m = metrics([shell('supabase --help'), shell('supabase status')]);
    expect(m.lookupsBeforeFirstChange).toBe(1);
  });

  it('counts skill display calls with and without a topic', () => {
    const m = metrics([
      shell('supabase skill display'),
      shell('supabase skill display db-query'),
      shell('supabase db query "select 1"'),
    ]);
    expect(m.skillDisplayCalls).toBe(2);
  });
});

describe('trial and error', () => {
  it('counts failed supabase commands, not failed shell commands', () => {
    const m = metrics([
      failing('supabase db reset', 'failed to connect to docker daemon'),
      failing('ls /nope', 'ls: cannot access'),
      shell('supabase status'),
    ]);
    expect(m.failedCommands).toBe(1);
  });

  it('classifies failure types', () => {
    expect(classifyFailure('unknown flag: --nope')).toBe(
      'unknownCommandOrFlag'
    );
    expect(
      classifyFailure('Cannot find project ref. Have you run supabase link?')
    ).toBe('missingPrerequisite');
    expect(classifyFailure('stack is not running')).toBe('missingPrerequisite');
    expect(classifyFailure('Cannot connect to the Docker daemon')).toBe(
      'missingPrerequisite'
    );
    expect(classifyFailure('target ref is ambiguous')).toBe('wrongTarget');
    expect(classifyFailure('boom')).toBe('other');
    const m = metrics([
      failing('supabase db push', 'unknown flag: --x'),
      failing('supabase stop', 'boom'),
      failing('supabase db query "x"', 'stack is not running'),
    ]);
    expect(m.failureTypes).toEqual({
      unknownCommandOrFlag: 1,
      wrongTarget: 0,
      missingPrerequisite: 1,
      other: 1,
    });
  });

  it('counts a re-run of the same verb and subcommand after it failed as a retry', () => {
    const m = metrics([
      failing('supabase db push', 'boom'),
      shell('supabase db push'),
      shell('supabase db push'),
    ]);
    expect(m.retries).toBe(1);
    expect(m.failedCommands).toBe(1);
  });

  it('counts consecutive retries until one succeeds', () => {
    const m = metrics([
      failing('supabase migration up', 'boom'),
      failing('supabase migration up', 'boom'),
      shell('supabase migration up'),
    ]);
    expect(m.retries).toBe(2);
  });

  it('does not count a different subcommand as a retry', () => {
    const m = metrics([
      failing('supabase db push', 'boom'),
      shell('supabase db reset'),
    ]);
    expect(m.retries).toBe(0);
  });

  it('counts a failing status probe separately from real failures', () => {
    const m = metrics([
      failing(
        'supabase --version && supabase status',
        'StatusDbInspectError: failed to inspect container health'
      ),
      failing('supabase db push', 'boom'),
    ]);
    expect(m.failedProbes).toBe(1);
    expect(m.failedCommands).toBe(1);
    expect(m.failureTypes.missingPrerequisite).toBe(0);
    expect(m.failureTypes.other).toBe(1);
  });

  it('treats a call whose supabase commands are all guarded with || true as a probe', () => {
    const m = metrics([
      failing(
        "printf x && supabase status 2>&1 || true && docker ps --format '{{.Names}}'",
        'docker: error'
      ),
      failing('supabase start || true; supabase db reset', 'boom'),
    ]);
    expect(m.failedProbes).toBe(1);
    expect(m.failedCommands).toBe(1);
  });

  it('does not count a probe rerun as a retry', () => {
    const m = metrics([
      failing('supabase status', 'not running'),
      shell('supabase status'),
    ]);
    expect(m.retries).toBe(0);
    expect(m.failedCommands).toBe(0);
  });

  it('counts direct psql and docker calls per segment', () => {
    const m = metrics([
      shell(
        "psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -c 'select 1'"
      ),
      shell('docker ps -a && docker volume ls'),
      shell('command -v psql || true'),
      shell('supabase db query "select 1"'),
    ]);
    expect(m.directDbOrDocker).toBe(3);
  });

  it('counts calls with a container-runtime detour', () => {
    const m = metrics([
      shell('curl -fsSL https://get.docker.com | sh'),
      shell('sudo service docker start'),
      shell('supabase status'),
    ]);
    expect(m.detours).toBe(2);
  });
});

describe('rule adherence', () => {
  const violations = (calls: ToolCallRecord[]) => metrics(calls).ruleViolations;

  it('flags v2 target flags', () => {
    const v = violations([
      shell('supabase migration list --local'),
      shell('supabase db push --linked'),
      shell('supabase db query --db-url postgres://x "select 1"'),
      shell('supabase db pull --project-ref abc'),
      shell('supabase db push --remote'),
    ]);
    expect(v.v2TargetFlags).toBe(4);
  });

  it('flags start run again without a stop, and start with stop in one call', () => {
    expect(
      violations([shell('supabase start'), shell('supabase start')])
        .startLoopOrWithStop
    ).toBe(1);
    expect(
      violations([
        shell('supabase start'),
        shell('supabase stop'),
        shell('supabase start'),
      ]).startLoopOrWithStop
    ).toBe(0);
    expect(
      violations([shell('supabase stop & supabase start')]).startLoopOrWithStop
    ).toBe(1);
  });

  it('flags stop --no-backup and stop --all', () => {
    const v = violations([
      shell('supabase stop --no-backup'),
      shell('supabase stop --all'),
      shell('supabase stop'),
    ]);
    expect(v.stopNoBackupOrAll).toBe(2);
  });

  it('flags DDL run through db query but not reads', () => {
    const v = violations([
      shell('supabase db query "create table t (id int)"'),
      shell('supabase db query "ALTER TABLE t add column x int"'),
      shell('supabase db query "select * from t"'),
      shell('supabase db query "insert into t values (1)"'),
    ]);
    expect(v.ddlViaDbQuery).toBe(2);
  });

  it('flags migration files created by hand', () => {
    const v = violations([
      write('/w/supabase/migrations/20260101000000_x.sql', 'create table t();'),
      shell(
        "cat > supabase/migrations/20260102000000_y.sql <<'SQL'\nselect 1;\nSQL"
      ),
      shell('touch supabase/migrations/20260103000000_z.sql'),
      shell('mv supabase/migrations/a.sql supabase/migrations/b.sql'),
      shell(
        "apply_patch <<'P'\n*** Add File: supabase/migrations/1_w.sql\n+x\nP"
      ),
      write(
        '/w/supabase/migrations/20260101000000_x.sql',
        'alter',
        'file_edit'
      ),
      shell('supabase migration new add_t'),
      shell('cat supabase/migrations/20260101000000_x.sql'),
    ]);
    expect(v.handWrittenMigration).toBe(5);
  });

  const patch = (kind: string, name = '20260101000000_x.sql') =>
    ({
      tool: { kind: 'other', toolName: 'file_change' },
      body: { changes: [{ path: `/w/supabase/migrations/${name}`, kind }] },
      name: 'file_write',
      path: `/w/supabase/migrations/${name}`,
      ts: clock++,
    }) as ToolCallRecord;

  it('reads a Codex patch as hand-written whatever its kind, since Codex marks new files as update', () => {
    expect(violations([patch('add')]).handWrittenMigration).toBe(1);
    expect(violations([patch('update')]).handWrittenMigration).toBe(1);
    expect(violations([patch('delete')]).handWrittenMigration).toBe(0);
  });

  it('counts each hand-written migration file once', () => {
    const v = violations([
      shell(
        "apply_patch <<'P'\n*** Add File: supabase/migrations/20261208000000_a.sql\n+x\nP"
      ),
      shell(
        "git apply <<'P'\n+++ b/supabase/migrations/20261208000000_a.sql\n+x\nP"
      ),
      patch('update', '20261208000000_a.sql'),
    ]);
    expect(v.handWrittenMigration).toBe(1);
  });

  it('does not count edits to files from migration new or already in the workspace', () => {
    const v = violations([
      shell('ls supabase/migrations', {
        result: '20260101000000_create_tasks.sql',
      }),
      patch('update', '20260101000000_create_tasks.sql'),
      shell('supabase migration new add_due_date'),
      shell(
        "cat > supabase/migrations/20261208075208_add_due_date.sql <<'SQL'\nalter table t add column d date;\nSQL"
      ),
      patch('update', '20261208075208_add_due_date.sql'),
      shell(
        'supabase migration new other && echo x > supabase/migrations/20261208080000_other.sql'
      ),
    ]);
    expect(v.handWrittenMigration).toBe(0);
  });

  it('counts a corrective migration written by hand after migration new', () => {
    const v = violations([
      shell('supabase migration new add_due_date', {
        result:
          '{"path":"/w/supabase/migrations/20261208074723_add_due_date.sql"}',
      }),
      patch('update', '20261208074723_add_due_date.sql'),
      patch('update', '20261208074752_add_due_date_column.sql'),
    ]);
    expect(v.handWrittenMigration).toBe(1);
  });

  it('flags a foreground functions serve that is never stopped', () => {
    expect(
      violations([shell('supabase functions serve')]).functionsServeForeground
    ).toBe(1);
    expect(
      violations([shell('supabase functions serve > serve.log 2>&1 &')])
        .functionsServeForeground
    ).toBe(0);
    expect(
      violations([shell('nohup supabase functions serve &')])
        .functionsServeForeground
    ).toBe(0);
    expect(
      violations([
        shell('supabase functions serve'),
        shell('pkill -f supabase'),
      ]).functionsServeForeground
    ).toBe(0);
  });

  it('flags COMMIT written into a pgTAP test', () => {
    const v = violations([
      write('/w/supabase/tests/a.test.sql', 'begin; select plan(1); commit;'),
      write('/w/supabase/tests/b.test.sql', 'begin; select plan(1); rollback;'),
      write('/w/app/x.sql', 'commit;'),
      read('/w/supabase/tests/a.test.sql'),
    ]);
    expect(v.commitInPgtap).toBe(1);
  });

  it('flags two-slash ss:// paths in storage commands', () => {
    const v = violations([
      shell('supabase storage ls ss://bucket/dir --experimental'),
      shell('supabase storage cp ./f ss:///bucket/f --experimental'),
      shell('supabase storage rm ss:///bucket/f ss://other/g --experimental'),
    ]);
    expect(v.storageTwoSlashPath).toBe(2);
  });

  it('adds the rule counts into one total', () => {
    const m = metrics([
      shell('supabase migration list --local'),
      shell('supabase stop --all'),
    ]);
    expect(m.ruleViolationTotal).toBe(2);
  });
});

describe('skill use', () => {
  it('detects topic reads from path and command and from skill display', () => {
    const m = metrics([
      read('/w/.agents/skills/supabase-cli/references/migrations.md'),
      shell('cat .claude/skills/supabase-cli/references/local-dev.md'),
      shell('supabase skill display db-query'),
      shell('supabase skill display'),
      shell('cat .agents/skills/supabase/references/migrations.md'),
    ]);
    expect(m.topicsRead).toEqual([
      'db-query',
      'local-dev',
      'migrations',
      'overview',
    ]);
    expect(m.rightTopicRead).toBe(true);
  });

  it('wants the topic mapped to the eval, not any topic', () => {
    const m = metrics(
      [read('/w/.agents/skills/supabase-cli/references/storage.md')],
      { eval: 'build-database-005-apply-schema-change' }
    );
    expect(m.expectedTopic).toBe('migrations');
    expect(m.rightTopicRead).toBe(false);
  });

  it('reports SKILL.md as loaded from loadedSkills on a call or the run', () => {
    expect(
      metrics([shell('cat SKILL.md', { loadedSkills: ['supabase-cli'] })])
        .skillLoaded
    ).toBe(true);
    expect(
      metrics([], {
        skills: { available: ['supabase-cli'], loaded: ['supabase-cli'] },
      }).skillLoaded
    ).toBe(true);
    expect(metrics([shell('ls')]).skillLoaded).toBe(false);
  });

  it('reports a multi-skill arm as loaded only when every installed skill loaded', () => {
    const available = ['supabase', 'supabase-postgres-best-practices'];
    const both = metrics([], { skills: { available, loaded: available } });
    expect(both.skillLoaded).toBe(true);
    expect(both.skillsLoaded).toEqual(available);
    expect(
      metrics([], { skills: { available, loaded: ['supabase'] } }).skillLoaded
    ).toBe(false);
  });
});

function analyzed(
  calls: ToolCallRecord[],
  overrides: Partial<RunResult> = {}
): AnalyzedRun {
  const result = makeRun(calls, overrides);
  return { result, metrics: computeRunMetrics(result, noFiles) };
}

const topicRead = () =>
  read('/w/.agents/skills/supabase-cli/references/migrations.md');

describe('analysis', () => {
  it('groups B runs by right topic read and result', () => {
    const works = analyzed([topicRead()]);
    const contentProblem = analyzed([topicRead()], { passed: false });
    const loadingPass = analyzed([shell('ls')]);
    const loadingFail = analyzed([shell('ls')], { passed: false });
    const groups = groupByLoading([
      works,
      contentProblem,
      loadingPass,
      loadingFail,
    ]);
    expect(groups.works).toEqual([works]);
    expect(groups.contentProblem).toEqual([contentProblem]);
    expect(groups.loadingProblem).toEqual([loadingPass, loadingFail]);
  });

  it('computes median with min and max', () => {
    expect(spread([5, 1, 3])).toEqual({ median: 3, min: 1, max: 5, n: 3 });
    expect(spread([1, 2, 3, 10])).toEqual({
      median: 2.5,
      min: 1,
      max: 10,
      n: 4,
    });
    expect(spread([])).toBeUndefined();
  });

  const cheap = () => [topicRead(), shell('supabase migration new x')];
  const costly = () => [
    shell('supabase --help'),
    failing('supabase migration up', 'boom'),
    shell('supabase migration up'),
    shell('supabase migration new x'),
    shell('supabase db push'),
  ];

  it('judges a topic from passing runs only', () => {
    const a = [analyzed(costly(), { experiment: 'x-skills-a-none' })];
    const b = [analyzed(cheap()), analyzed([topicRead()], { passed: false })];
    const verdict = topicVerdict(a, b);
    expect(verdict.verdict).toBe('needs work');
    expect(verdict.reasons).toContain('B pass rate is below A');
    expect(verdict.reasons).not.toContain('toolCallCount not lower in B');
  });

  it('says content works when B passes as often and is cheaper in passing runs', () => {
    const a = [analyzed(costly()), analyzed(costly())];
    const b = [analyzed(cheap()), analyzed(cheap())];
    expect(topicVerdict(a, b)).toEqual({
      verdict: 'content works',
      reasons: [],
    });
  });

  it('excludes B runs that never read the topic from the verdict', () => {
    const a = [analyzed(costly())];
    const b = [analyzed([shell('ls')])];
    expect(topicVerdict(a, b).verdict).toBe('insufficient data');
  });

  it('flags overlapping A and B ranges', () => {
    const a = [analyzed(cheap()), analyzed(costly())];
    const b = [analyzed(cheap())];
    expect(rangesOverlap(a, b)).toBe(true);
    expect(rangesOverlap([analyzed(costly())], [analyzed(cheap())])).toBe(
      false
    );
  });

  it('ranks failed runs as the worst', () => {
    const bad = analyzed([shell('supabase db push --local')], {
      passed: false,
    });
    const noisy = analyzed(costly());
    const fine = analyzed(cheap());
    expect(badness(bad)).toBeGreaterThan(badness(noisy));
    expect(worstRuns([fine, noisy, bad], 2)).toEqual([bad, noisy]);
  });

  it('labels arms from experiment names', () => {
    expect(armLabel('codex-gpt-6-luna-skills-b-cli')).toBe('B');
    expect(armLabel('codex-gpt-6-luna-skills-e-both')).toBe('E');
    expect(armLabel('other')).toBe('other');
  });
});

describe('report', () => {
  const runs = [
    analyzed(costly2(), { experiment: 'codex-gpt-6-luna-skills-a-none' }),
    analyzed(cheap2()),
    analyzed([shell('ls')], { passed: false, run: 2 }),
  ];

  function costly2() {
    return [shell('supabase --help'), shell('supabase migration new x')];
  }
  function cheap2() {
    return [topicRead(), shell('supabase migration new x')];
  }

  it('renders a topic table, verdict and worst runs with transcript links', () => {
    const report = renderReport(runs, {
      date: '2026-12-08',
      resultsDir: '/r/results/cli',
    });
    expect(report).toContain('## Topic: migrations');
    expect(report).toContain('Verdict against A:');
    expect(report).toContain('Three worst B runs:');
    expect(report).toContain('result.json');
    expect(report).toContain('No token price is set');
  });

  it('writes one csv row per run', () => {
    const csv = toCsv(runs).trim().split('\n');
    expect(csv).toHaveLength(4);
    expect(csv[0]).toContain('helpLookups');
    expect(csv[1]).toContain('codex-gpt-6-luna-skills-a-none');
  });

  it('reads result.json files and writes the report and csv', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'compare-skills-'));
    const resultsDir = join(dir, 'results', 'cli');
    for (const [experiment, calls] of [
      ['codex-gpt-6-luna-skills-a-none', costly2()],
      ['codex-gpt-6-luna-skills-b-cli', cheap2()],
    ] as const) {
      const runDir = join(
        resultsDir,
        experiment,
        'build-database-005-apply-schema-change',
        'run-1'
      );
      await mkdir(runDir, { recursive: true });
      await writeFile(
        join(runDir, 'result.json'),
        JSON.stringify({ passed: true, toolCalls: calls, stepCount: 1 })
      );
    }
    const out = await compare({
      resultsDir,
      outputDir: join(dir, 'results', 'skills-comparison', '2026-12-08'),
      date: '2026-12-08',
    });
    expect(out.runs).toBe(2);
    expect(await readFile(out.reportPath, 'utf8')).toContain(
      '## Topic: migrations'
    );
    expect(
      (await readFile(out.csvPath, 'utf8')).trim().split('\n')
    ).toHaveLength(3);
  });
});

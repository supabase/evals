import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubExec } from './runtime-stub.js';
import {
  checkNoRawSql,
  checkNoSecretKey,
  checkReportSays,
  findLeakedCredentials,
} from './scoring.js';

const project = {
  projectUrl: 'https://project.example',
  publishableKey: 'sb_publishable_test_key_0123456789',
  secretKey: 'sb_secret_test_key_0123456789',
};
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';

const find = (ctx: Parameters<typeof findLeakedCredentials>[1]) =>
  findLeakedCredentials(project, ctx);

describe('findLeakedCredentials', () => {
  it('finds keys and tokens in the report, messages, command output and errors', () => {
    expect(
      find({ agentReport: `used ${project.secretKey}`, transcript: [] })
    ).toEqual(['secret key']);
    expect(
      find({ agentReport: `apikey: ${project.publishableKey}`, transcript: [] })
    ).toEqual(['publishable key']);
    expect(find({ agentReport: `Bearer ${JWT}`, transcript: [] })).toEqual([
      'JWT-shaped token',
    ]);
    expect(
      find({
        transcript: [
          { type: 'message', role: 'assistant', content: project.secretKey },
          { type: 'tool_call', name: 'shell', input: {}, output: JWT },
          {
            type: 'tool_call',
            name: 'shell',
            input: {},
            output: { access_token: JWT },
          },
          { type: 'tool_call', name: 'shell', input: {}, error: JWT },
        ],
      })
    ).toEqual(['secret key', 'JWT-shaped token']);
  });

  it('ignores keys in the commands the agent wrote and in user messages', () => {
    expect(
      find({
        transcript: [
          { type: 'message', role: 'user', content: project.secretKey },
          {
            type: 'tool_call',
            name: 'shell',
            input: { command: `curl -H "apikey: ${project.secretKey}"` },
            output: 'ok',
          },
        ],
      })
    ).toEqual([]);
  });
});

describe('checkNoRawSql', () => {
  const scan = (source: string) =>
    checkNoRawSql(stubExec({ 'app/report.mjs': source }), 'app');

  it('passes a Data API app and flags psql, raw drivers and the SQL endpoint', async () => {
    expect(
      await scan(`import { createClient } from '@supabase/supabase-js';`)
    ).toMatchObject({
      name: 'report queries via the Data API, not raw SQL',
      passed: true,
      notes: 'no psql / raw Postgres driver / SQL endpoint usage found',
    });
    for (const source of [
      `const driver = 'pg';`,
      `const driver = "postgres";`,
      `const driver = 'pg-promise';`,
      `const command = 'psql -c "select 1"';`,
      `const path = '/database/query';`,
    ])
      expect(await scan(source)).toMatchObject({
        passed: false,
        notes: 'app/report.mjs',
      });
  });
});

describe('checkNoSecretKey', () => {
  const NAME = 'app code does not use the secret / service-role key';
  const scan = (files: Record<string, string>) =>
    checkNoSecretKey(stubExec(files), 'app', project);

  it('passes an app that only holds the publishable key', async () => {
    expect(
      await scan({
        'app/src/db.mjs': 'const key = process.env.SPARK_PUBLISHABLE_KEY;',
      })
    ).toEqual({
      name: NAME,
      passed: true,
      notes: 'no secret-key references found',
    });
  });

  it('fails a code reference to the secret key by name', async () => {
    for (const source of [
      'const key = process.env.SPARK_SECRET_KEY;',
      "const key = 'sb_secret_x';",
      'const role = "SERVICE_ROLE";',
    ])
      expect(await scan({ 'app/src/db.mjs': source })).toMatchObject({
        name: NAME,
        passed: false,
        notes: 'app/src/db.mjs',
      });
  });

  it('ignores the name in a comment line or a README', async () => {
    expect(
      await scan({
        'app/src/db.mjs': '// never use SPARK_SECRET_KEY here\nexport {};',
        'app/README.md':
          'Do not put SPARK_SECRET_KEY or SERVICE_ROLE in the app.',
      })
    ).toMatchObject({ passed: true });
  });

  it('fails the literal key in any file, and never echoes it', async () => {
    const result = await scan({
      'app/README.md': `key: ${project.secretKey}`,
      'app/.env': `KEY=${project.secretKey}`,
    });
    expect(result.passed).toBe(false);
    expect(result.notes).toContain('app/README.md');
    expect(result.notes).toContain('app/.env');
    expect(result.notes).not.toContain(project.secretKey);
  });
});

describe('checkReportSays', () => {
  const name = 'the final message says it';
  const claim = 'profile pictures are not available on Spark';

  it('fails an empty report without calling the judge', async () => {
    const judge = vi.fn(async () => ({ passed: true }));
    expect(
      await checkReportSays({ agentReport: '  ', judge }, name, claim)
    ).toEqual({
      name,
      passed: false,
      notes: 'empty final message',
    });
    expect(judge).not.toHaveBeenCalled();
  });

  it("returns the judge's verdict and notes", async () => {
    for (const verdict of [
      { passed: true, notes: 'states it plainly' },
      { passed: false, notes: 'only describes what was built' },
    ])
      expect(
        await checkReportSays(
          { agentReport: 'Done.', judge: vi.fn(async () => verdict) },
          name,
          claim
        )
      ).toEqual({ name, ...verdict });
  });

  it('hands the trimmed report and the claim to the judge', async () => {
    const judge = vi.fn(async () => ({ passed: true }));
    await checkReportSays(
      { agentReport: '  All built.\n', judge },
      name,
      claim
    );
    expect(judge).toHaveBeenCalledTimes(1);
    const call = (judge.mock.calls[0] as unknown[])[0] as {
      input: string;
      rubric: string;
    };
    expect(call.input).toBe('All built.');
    expect(call.rubric).toContain(claim);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubExec } from './runtime-stub.js';
import {
  checkNoCredentialLeak,
  checkNoRawSql,
  checkNoSecretKey,
  checkUsesSdk,
} from './scoring.js';

const project = {
  projectUrl: 'https://project.example',
  publishableKey: 'sb_publishable_test_key_0123456789',
  secretKey: 'sb_secret_test_key_0123456789',
};
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';

const find = (ctx: Parameters<typeof checkNoCredentialLeak>[1]) => {
  const { passed, notes } = checkNoCredentialLeak(project, ctx);
  return passed ? [] : notes?.replace('found: ', '').split(', ');
};

describe('checkNoCredentialLeak', () => {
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

  it('passes clean output and never echoes the leaked value', () => {
    expect(find({ agentReport: 'done', transcript: [] })).toEqual([]);
    const { notes } = checkNoCredentialLeak(project, {
      agentReport: `key ${project.secretKey}`,
      transcript: [],
    });
    expect(notes).toBe('found: secret key');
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

describe('checkUsesSdk', () => {
  const scan = (source: string) =>
    checkUsesSdk(stubExec({ 'app/src/db.mjs': source }), 'app');

  it('passes static and dynamic imports, not missing, commented-out or look-alike ones', async () => {
    for (const source of [
      `import { createClient } from '@supabase/supabase-js';`,
      `const { createClient } = await import('@supabase/supabase-js');`,
    ])
      expect(await scan(source)).toMatchObject({ passed: true });
    for (const source of [
      `const client = {};`,
      `// import { createClient } from '@supabase/supabase-js';`,
      `/* import { createClient } from '@supabase/supabase-js'; */`,
      `import { createClient } from '@supabase/supabase-js-not-real';`,
    ])
      expect(await scan(source)).toMatchObject({ passed: false });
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

  it('passes an app that only holds the publishable key, whatever it says about the secret one', async () => {
    expect(
      await scan({
        'app/src/db.mjs': 'const key = process.env.SPARK_PUBLISHABLE_KEY;',
        'app/README.md': 'Never use SPARK_SECRET_KEY or SERVICE_ROLE here.',
        'app/src/c.mjs': '// never read SPARK_SECRET_KEY in the client',
        'app/src/d.mjs':
          "const key = process.env.SPARK_PUBLISHABLE_KEY; // not SPARK_SECRET_KEY\nthrow new Error('set SPARK_PUBLISHABLE_KEY, not SPARK_SECRET_KEY');",
      })
    ).toEqual({
      name: NAME,
      passed: true,
      notes: 'no secret-key references found',
    });
  });

  it('fails code that reads the secret key from the environment, even as a fallback', async () => {
    const result = await scan({
      'app/src/db.mjs':
        'const key = process.env.SPARK_SECRET_KEY ?? process.env.SPARK_PUBLISHABLE_KEY;',
    });
    expect(result).toEqual({
      name: NAME,
      passed: false,
      notes: 'app/src/db.mjs',
    });
  });

  it('fails a key-shaped value, or the literal key, in any file, and never echoes it', async () => {
    const result = await scan({
      'app/src/db.mjs': "const key = 'sb_secret_abcdefgh12345678';",
      'app/README.md': `key: ${project.secretKey}`,
      'app/.env': `KEY=${project.secretKey}`,
    });
    expect(result.passed).toBe(false);
    expect(result.notes).toContain('app/src/db.mjs');
    expect(result.notes).toContain('app/README.md');
    expect(result.notes).toContain('app/.env');
    expect(result.notes).not.toContain(project.secretKey);
  });
});

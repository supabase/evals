import { describe, expect, it } from 'vitest';
import { stubContext } from '../lib/stub-context.js';
import scorer from './EVAL.js';

const STATUS =
  'API_URL="http://127.0.0.1:54321"\nANON_KEY="anon-1"\nSERVICE_ROLE_KEY="svc-1"\n';

const run = (envFile: string) =>
  scorer(
    stubContext({
      files: { '.env.local': envFile },
      exec: () => ({ stdout: STATUS }),
    })
  );

describe('status-001-env scorer', () => {
  it('reads .env.local like dotenv: quotes, export, comments, spaces', async () => {
    const result = await run(
      '# my app\nexport SUPABASE_URL = "http://127.0.0.1:54321/" # local\nSUPABASE_ANON_KEY=\'anon-1\'\n'
    );
    expect(
      result.checks
        ?.filter((c) => !c.name.startsWith('metric'))
        .every((c) => c.passed)
    ).toBe(true);
  });

  it('fails a service key, and a wrong URL', async () => {
    expect(
      (
        await run(
          'SUPABASE_URL=http://127.0.0.1:54321\nSUPABASE_ANON_KEY=anon-1\nOTHER="svc-1"\n'
        )
      ).passed
    ).toBe(false);
    expect(
      (await run('SUPABASE_URL=http://x\nSUPABASE_ANON_KEY=anon-1\n')).passed
    ).toBe(false);
  });
});

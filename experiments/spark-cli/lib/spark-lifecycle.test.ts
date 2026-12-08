import type { CommandResult } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import {
  ARM_IDS,
  type ArmId,
  armArgv,
} from '../../../evals/spark-cli/lib/arm-form.js';
import { ctxArm } from '../../../evals/spark-cli/lib/status.js';
import { sparkArm } from './arm.js';
import {
  NO_STACK_MESSAGE,
  SPARK_PROJECT_CHECK,
  sparkLifecycle,
} from './spark-lifecycle.js';

const OK: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };

function recorder(
  armId: string,
  result: CommandResult = OK,
  execResult: CommandResult = result
) {
  const runs: { argv: readonly string[]; stdin?: string }[] = [];
  const execs: string[] = [];
  return {
    runs,
    execs,
    ctx: {
      armId,
      home: '/home/node',
      workspace: '/workspace',
      run: async (argv: readonly string[], options?: { stdin?: string }) => {
        runs.push({ argv, stdin: options?.stdin });
        return result;
      },
      exec: async (command: string) => {
        execs.push(command);
        return execResult;
      },
    },
  };
}

describe('sparkLifecycle', () => {
  it('makes every harness call in the arm form, status included', async () => {
    for (const arm of ARM_IDS.filter((id) => id !== 'postgres')) {
      const { ctx, runs } = recorder(arm);
      const hooks = sparkLifecycle(ctx);
      await hooks.cleanup?.();
      await hooks.start?.();
      await hooks.seed?.('select 1');
      await hooks.status?.();
      await hooks.stop?.();
      await hooks.ensureReady?.();
      await hooks.teardown?.();
      const form = (
        command: Parameters<typeof armArgv>[1],
        ...rest: string[]
      ) => [...armArgv(arm as ArmId, command), ...rest];
      expect(runs).toEqual([
        { argv: form('stop'), stdin: undefined },
        { argv: form('start'), stdin: undefined },
        { argv: form('db query'), stdin: 'select 1' },
        { argv: form('status', '-o', 'json'), stdin: undefined },
        { argv: form('stop'), stdin: undefined },
        { argv: form('status', '-o', 'json'), stdin: undefined },
        { argv: form('stack destroy', '--yes'), stdin: undefined },
      ]);
      // No edge runtime, no --no-backup, no legacy -x names.
      expect(JSON.stringify(runs)).not.toMatch(/no-backup|"-x"|functions/);
    }
  });

  it('seeds a multi-statement script one `db query` per statement', async () => {
    const { ctx, runs } = recorder('ns-full');
    await sparkLifecycle(ctx).seed?.(
      'create table t (n int);\ninsert into t values (1);\n'
    );
    expect(runs.map((r) => r.stdin)).toEqual([
      'create table t (n int);',
      'insert into t values (1);',
    ]);
  });

  it('uses the namespace and flag spellings the study pins', async () => {
    const flag = recorder('flag');
    await sparkLifecycle(flag.ctx).status?.();
    expect(flag.runs[0].argv).toEqual(['status', '--spark', '-o', 'json']);
    const ns = recorder('ns-proxy');
    await sparkLifecycle(ns.ctx).teardown?.();
    expect(ns.runs[0].argv).toEqual(['spark', 'stack', 'destroy', '--yes']);
  });

  it('teardown treats "no stack exists" as success and throws on anything else', async () => {
    const fail = (stderr: string): CommandResult => ({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr,
    });
    const none = recorder(
      'ns-full',
      fail(`${NO_STACK_MESSAGE} was found for this project.`),
      OK
    );
    await expect(
      sparkLifecycle(none.ctx).teardown?.()
    ).resolves.toBeUndefined();
    const other = recorder('ns-full', fail('docker daemon not running'), OK);
    await expect(sparkLifecycle(other.ctx).teardown?.()).rejects.toThrow(
      /\[spark stack destroy\] failed: docker daemon/
    );
  });

  it('teardown ignores a destroy failure when the workspace is not a Spark project', async () => {
    const empty = recorder(
      'flag',
      {
        ok: false,
        exitCode: 1,
        stdout: 'USAGE\n  supabase <subcommand>',
        stderr: '',
      },
      {
        ok: false,
        exitCode: 2,
        stdout: '',
        stderr: 'awk: cannot open supabase/config.toml',
      }
    );
    await expect(
      sparkLifecycle(empty.ctx).teardown?.()
    ).resolves.toBeUndefined();
    expect(empty.execs).toEqual([SPARK_PROJECT_CHECK]);
  });

  it('keeps the default lifecycle for postgres and only adds prepare', async () => {
    const { ctx, execs, runs } = recorder('postgres');
    const hooks = sparkLifecycle(ctx);
    expect(Object.keys(hooks)).toEqual(['prepare']);
    await hooks.prepare?.();
    expect(execs).toEqual(['rm -f supabase/config.spark.toml']);
    expect(runs).toEqual([]);
  });

  it('moves config.spark.toml over config.toml for Spark arms', async () => {
    const { ctx, execs } = recorder('inplace');
    await sparkLifecycle(ctx).prepare?.();
    expect(execs).toEqual([
      'if [ -f supabase/config.spark.toml ]; then mv -f supabase/config.spark.toml supabase/config.toml; fi',
    ]);
  });

  it('fails start loudly and needs a known arm', async () => {
    const failed = recorder('flag', {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: 'boom',
    });
    await expect(sparkLifecycle(failed.ctx).start?.()).rejects.toThrow(/boom/);
    expect(() => sparkLifecycle(recorder('nope').ctx)).toThrow(/armId/);
  });
});

describe('sparkArm', () => {
  it('sets the same Spark executable env in every arm and mounts the binary', () => {
    for (const arm of ARM_IDS) {
      const options = sparkArm(arm);
      expect(options.armId).toBe(arm);
      expect(options.env?.SUPABASE_EXPERIMENTAL_SPARK_EXECUTABLE).toBe(
        '/opt/spark/spark'
      );
      expect(Object.values(options.extraMounts ?? {})).toEqual([
        '/opt/spark/spark',
      ]);
    }
  });

  it('drops the services exclude for Spark arms, keeps it for postgres', () => {
    for (const arm of ARM_IDS) {
      expect(sparkArm(arm).excludeServices).toBe(
        arm === 'postgres' ? undefined : false
      );
    }
  });

  it('mounts sb.sh for oracle runs only', () => {
    expect(
      Object.values(sparkArm('flag', { oracle: true }).extraMounts ?? {})
    ).toContain('/opt/oracle/sb.sh');
    expect(Object.values(sparkArm('flag').extraMounts ?? {})).not.toContain(
      '/opt/oracle/sb.sh'
    );
  });

  it('runs the inplace build under an A/A arm id: clone, lifecycle and scorer arm follow the build, the call log keeps the id', async () => {
    const inplace = sparkArm('inplace');
    for (const id of ['a1', 'a2']) {
      const aa = sparkArm(id, { buildArm: 'inplace' });
      expect(aa.armId).toBe(id);
      expect(aa.cliRepoPath).toBe(inplace.cliRepoPath);
      expect(aa.excludeServices).toBe(false);
      expect(aa.env).toEqual(inplace.env);
      expect(aa.extraMounts).toEqual(inplace.extraMounts);

      const { ctx, runs } = recorder(id);
      const hooks = aa.lifecycle?.(ctx);
      await hooks?.status?.();
      expect(runs[0].argv).toEqual(
        armArgv('inplace', 'status').concat('-o', 'json')
      );
      expect(ctxArm({ arm: { id } })).toBe('inplace');
    }
    expect(() => sparkArm('a1')).toThrow(/unknown arm/);
    expect(() => sparkArm('a1', { buildArm: 'flag' })).toThrow(/AA_BUILD_ARMS/);
    expect(() => sparkArm('flag', { buildArm: 'inplace' })).toThrow(
      /AA_BUILD_ARMS/
    );
  });
});

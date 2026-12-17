import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEvalMarkdown } from '@supabase-evals/core/eval-markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLocalStackTools,
  buildToolSurfaceAddendum,
  resolveSandboxPath,
  truncateOutput,
  wrapSelectAsJson,
} from '../src/local-stack-runtime.js';
import {
  SANDBOX_DOCKERFILE_PATH,
  SUPABASE_CLI_VERSION,
  buildServiceWrapperScript,
  buildSupabaseStartCommand,
  computeExcludedServices,
  installSupabaseCli,
  startSupabaseProject,
} from '../src/supabase.js';
import {
  type DockerSandbox,
  assertAgentResolves,
  envArgs,
  proxyCaArgs,
} from '../src/docker-sandbox.js';
import {
  SKILLS_CLI_VERSION,
  SKILLS_INSTALL_AGENTS,
  SKILLS_INSTALL_DIR,
  SKILLS_INSTALL_DIRS,
  buildSkillsAddCommand,
  buildSkillsPrompt,
  frontmatterDescription,
  installSkills,
} from '../src/skills.js';
import { ALL_SUPABASE_SERVICES } from '../src/types.js';

describe('sandbox Dockerfile', () => {
  it('is a CLI-free base image carrying the common agent tooling', () => {
    const dockerfile = readFileSync(SANDBOX_DOCKERFILE_PATH, 'utf8');
    expect(dockerfile).toContain('FROM node:22-slim');
    // Common tooling shared by both eval modes.
    expect(dockerfile).toContain('postgresql-client');
    // Docker CLI 23 or newer. The Dockerfile says why.
    expect(dockerfile).toMatch(
      /COPY --from=docker:2[3-9][.\d]*-cli \/usr\/local\/bin\/docker /
    );
    expect(dockerfile).not.toContain('docker.io');
    // The Supabase CLI is NOT baked in — it's a local-stack component installed
    // at setup time (installSupabaseCli), so tools-mode sandboxes genuinely lack
    // it. The base image is therefore shared across modes and CLI versions.
    expect(dockerfile).not.toContain('ARG CLI_VERSION');
    expect(dockerfile).not.toContain('supabase.deb');
  });

  it("bakes in Vercel's skills CLI pinned via build arg", () => {
    const dockerfile = readFileSync(SANDBOX_DOCKERFILE_PATH, 'utf8');
    expect(dockerfile).toContain('ARG SKILLS_CLI_VERSION');
    expect(dockerfile).toContain(
      'npm install -g "skills@${SKILLS_CLI_VERSION}"'
    );
  });

  it('pins the Supabase CLI version installed at setup time', () => {
    // The pin moved out of the Dockerfile into installSupabaseCli.
    expect(SUPABASE_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('frontmatterDescription', () => {
  it('reads a quoted description containing colons', () => {
    const md = [
      '---',
      'name: supabase',
      'description: "Use when doing X. Triggers: a, b, c."',
      'metadata:',
      '  author: supabase',
      '---',
      '',
      '# Body',
    ].join('\n');
    expect(frontmatterDescription(md)).toBe(
      'Use when doing X. Triggers: a, b, c.'
    );
  });

  it('reads an unquoted single-line description', () => {
    expect(
      frontmatterDescription(
        '---\nname: pg\ndescription: Postgres tips.\n---\nbody'
      )
    ).toBe('Postgres tips.');
  });

  it('returns empty without frontmatter or without a description', () => {
    expect(frontmatterDescription('# Just a body')).toBe('');
    expect(frontmatterDescription('---\nname: solo\n---\nbody')).toBe('');
  });
});

describe('buildSkillsPrompt', () => {
  const entries = [
    { name: 'supabase', description: 'Use for Supabase tasks.', dir: 'x' },
    { name: 'pg', description: 'Postgres tips.', dir: 'y' },
  ];

  it('is empty when no skills are installed', () => {
    expect(buildSkillsPrompt('ai-sdk', [])).toBe('');
  });

  it('lists name+description and points at the install dir for files_read', () => {
    const prompt = buildSkillsPrompt('ai-sdk', entries);
    expect(prompt).toContain(SKILLS_INSTALL_DIR);
    expect(prompt).toContain('files_read');
    expect(prompt).toContain('SKILL.md');
    expect(prompt).toContain('- supabase: Use for Supabase tasks.');
    expect(prompt).toContain('- pg: Postgres tips.');
    // Discovery only — the full body must not be inlined here.
    expect(prompt).not.toContain('# Body');
  });

  it('is empty for every CLI agent, which discovers its own skills', () => {
    // Each CLI walks its own project scope and advertises the skills itself.
    // Our listing would duplicate that and name `files_read`, an ai-sdk-only
    // tool.
    for (const agent of ['claude-code', 'codex', 'grok', 'opencode'] as const) {
      expect(buildSkillsPrompt(agent, entries)).toBe('');
      expect(buildSkillsPrompt(agent, [])).toBe('');
    }
  });
});

describe('buildSkillsAddCommand', () => {
  it('installs for every CLI harness, source before the variadic --agent', () => {
    const command = buildSkillsAddCommand('/tmp/staging');
    expect(command).toBe(
      "skills add '/tmp/staging' --agent claude-code codex grok opencode --skill '*' --copy --yes"
    );
    // --agent is variadic: it eats every following non-flag token. The source
    // dir must precede it (otherwise the CLI fails with "Missing required
    // argument: source") and a flag must terminate the agent list.
    expect(command.indexOf('/tmp/staging')).toBeLessThan(
      command.indexOf('--agent')
    );
    expect(command).toMatch(/--agent (?:[a-z-]+ )+--skill/);
  });

  it('names the agents explicitly rather than letting the CLI guess', () => {
    // With no --agent the CLI falls back to every agent it knows, littering
    // the exported workspace; the fallback is also install-order dependent.
    expect(SKILLS_INSTALL_AGENTS).toEqual([
      'claude-code',
      'codex',
      'grok',
      'opencode',
    ]);
    expect(buildSkillsAddCommand()).toContain('--agent');
  });
});

describe('installSkills', () => {
  /** A DockerSandbox stub that records shell commands and fakes the install. */
  function fakeSandbox(present: readonly string[]) {
    const commands: string[] = [];
    return {
      commands,
      sandbox: {
        runShellAsRoot: async (command: string) => {
          commands.push(command);
          return { ok: true, exitCode: 0, stdout: '', stderr: '' };
        },
        runShell: async (command: string) => {
          commands.push(command);
          return { ok: true, exitCode: 0, stdout: '', stderr: '' };
        },
        copyToContainer: async () => {},
        fileExists: async (path: string) => present.includes(path),
        readFile: async () => '---\ndescription: Demo skill.\n---\nbody',
      } as unknown as DockerSandbox,
    };
  }

  const installedEverywhere = SKILLS_INSTALL_DIRS.map(
    (dir) => `${dir}/demo/SKILL.md`
  );

  it('is a no-op with no skills requested', async () => {
    const { sandbox, commands } = fakeSandbox([]);
    expect(await installSkills(sandbox, [])).toEqual([]);
    expect(commands).toEqual([]);
  });

  it('runs the per-agent install and reports the .claude/skills tree', async () => {
    const { sandbox, commands } = fakeSandbox(installedEverywhere);
    const entries = await installSkills(sandbox, [
      { name: 'demo', dir: '/host/demo' },
    ]);
    expect(entries).toEqual([
      {
        name: 'demo',
        description: 'Demo skill.',
        dir: `${SKILLS_INSTALL_DIR}/demo`,
      },
    ]);
    expect(commands).toContain(buildSkillsAddCommand());
  });

  it('installs into every harness project scope', () => {
    expect(SKILLS_INSTALL_DIRS).toEqual([
      '.claude/skills',
      '.agents/skills',
      '.grok/skills',
    ]);
    expect(SKILLS_INSTALL_DIR).toBe('.claude/skills');
  });

  it('throws when a skill is missing from any agent scope', async () => {
    for (const missing of SKILLS_INSTALL_DIRS) {
      const { sandbox } = fakeSandbox(
        installedEverywhere.filter((p) => !p.startsWith(`${missing}/`))
      );
      await expect(
        installSkills(sandbox, [{ name: 'demo', dir: '/host/demo' }])
      ).rejects.toThrow(`no ${missing}/demo/SKILL.md`);
    }
  });
});

describe('buildToolSurfaceAddendum', () => {
  it('describes the in-process tool surface for the ai-sdk agent', () => {
    const addendum = buildToolSurfaceAddendum('ai-sdk');
    // These are the tools buildLocalStackTools actually provides.
    expect(addendum).toContain('bash tool');
    expect(addendum).toContain('files tools');
    expect(addendum).toContain('The Supabase CLI (`supabase`)');
    expect(addendum).toContain('supabase start');
  });

  it('drops the CLI sentence when the agent installs the CLI itself', () => {
    const addendum = buildToolSurfaceAddendum('ai-sdk', {
      skipCliInstall: true,
    });
    expect(addendum).not.toContain('The Supabase CLI (`supabase`)');
    expect(addendum).not.toContain('supabase start');
    expect(addendum).toContain('docker, psql, git, and curl');
  });

  it('is empty for every CLI agent, which never sees these tools', () => {
    // createCliAgent ignores `args.tools`; a CLI agent works the workspace with
    // its own built-in tools, so naming ours would describe tools it lacks.
    for (const agent of ['claude-code', 'codex', 'grok', 'opencode'] as const) {
      expect(buildToolSurfaceAddendum(agent)).toBe('');
      expect(buildToolSurfaceAddendum(agent, { skipCliInstall: true })).toBe(
        ''
      );
    }
  });

  it('defaults to the docker-available text when docker is unspecified', () => {
    expect(buildToolSurfaceAddendum('ai-sdk')).toBe(
      buildToolSurfaceAddendum('ai-sdk', { docker: 'available' })
    );
  });

  it('claims docker is installed and reachable only when docker is available', () => {
    const addendum = buildToolSurfaceAddendum('ai-sdk', {
      docker: 'available',
    });
    expect(addendum).toContain('docker, psql, git, and curl are installed');
    expect(addendum).toContain(
      'Services started with `supabase start` are reachable on their default 127.0.0.1 ports.'
    );
  });

  it('describes docker as installed but daemon-less, with no reachability claim, for no-daemon', () => {
    const addendum = buildToolSurfaceAddendum('ai-sdk', {
      docker: 'no-daemon',
    });
    expect(addendum).toContain('psql, git, and curl are installed');
    expect(addendum).toContain(
      'docker is installed but there is no daemon for it to connect to'
    );
    expect(addendum).not.toContain('docker, psql, git, and curl');
    expect(addendum).not.toContain(
      'reachable on their default 127.0.0.1 ports'
    );
  });

  it('describes docker as not installed, with no reachability claim, for absent', () => {
    const addendum = buildToolSurfaceAddendum('ai-sdk', { docker: 'absent' });
    expect(addendum).toContain('psql, git, and curl are installed');
    expect(addendum).toContain('docker is not installed');
    expect(addendum).not.toContain('docker, psql, git, and curl');
    expect(addendum).not.toContain(
      'reachable on their default 127.0.0.1 ports'
    );
  });
});

describe('buildLocalStackTools bash description', () => {
  function bashDescription(docker: 'available' | 'no-daemon' | 'absent') {
    const tools = buildLocalStackTools({} as DockerSandbox, docker);
    return (tools.bash as { description?: string }).description ?? '';
  }

  it('names docker as installed for the default (available) state', () => {
    expect(bashDescription('available')).toContain(
      'docker, psql, git, and curl are installed'
    );
  });

  it('names docker as installed but daemon-less for no-daemon', () => {
    const description = bashDescription('no-daemon');
    expect(description).toContain('psql, git, and curl are installed');
    expect(description).toContain(
      'docker is installed but there is no daemon for it to connect to'
    );
    expect(description).not.toContain('docker, psql, git, and curl');
  });

  it('names docker as not installed for absent', () => {
    const description = bashDescription('absent');
    expect(description).toContain('psql, git, and curl are installed');
    expect(description).toContain('docker is not installed');
    expect(description).not.toContain('docker, psql, git, and curl');
  });
});

describe('SKILLS_CLI_VERSION', () => {
  it('is a pinned semver string', () => {
    expect(SKILLS_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('buildServiceWrapperScript', () => {
  it('appends the exclude flag to start and passes other commands through', () => {
    const script = buildServiceWrapperScript('/usr/bin/supabase', [
      'studio',
      'realtime',
    ]);
    expect(script).toContain('if [ "$1" = "start" ]; then');
    expect(script).toContain('start "$@" -x studio,realtime');
    expect(script).toContain('exec "$REAL" "$@"');
    expect(script).not.toContain('--db-url');
  });

  it('execs the real binary by its absolute path (shadows by PATH, no rename)', () => {
    const script = buildServiceWrapperScript('/usr/bin/supabase', []);
    expect(script).toContain('REAL="/usr/bin/supabase"');
    expect(script).not.toContain('supabase-cli');
  });

  it('injects --db-url for linked DB commands when a pooler-url path is given', () => {
    const script = buildServiceWrapperScript(
      '/usr/bin/supabase',
      [],
      '/work/supabase/.temp/pooler-url'
    );
    expect(script).toContain(
      'POOLER_URL_FILE="/work/supabase/.temp/pooler-url"'
    );
    expect(script).toContain(
      '"db push"|"db pull"|"db dump"|"db diff"|"migration repair"|"migration list"|"migration fetch"|"migration up")'
    );
    expect(script).toContain('--db-url "$(cat "$POOLER_URL_FILE")"');
    expect(script).not.toContain('-x ');
  });

  describe('executing the generated script', () => {
    const url = 'postgresql://postgres:pw@host.docker.internal:5432/postgres';
    const ref = 'abcdefghijklmnopqrst';
    const dirs: string[] = [];

    const wrapper = (version: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'wrapper-'));
      dirs.push(dir);
      const real = join(dir, 'real');
      writeFileSync(
        real,
        `#!/bin/bash\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\nprintf "%s\\n" "$@"\n`,
        { mode: 0o755 }
      );
      writeFileSync(join(dir, 'pooler-url'), url);
      const script = join(dir, 'supabase');
      writeFileSync(
        script,
        buildServiceWrapperScript(real, [], join(dir, 'pooler-url'), true, ref),
        { mode: 0o755 }
      );
      return (...args: string[]): string[] =>
        execFileSync('bash', [script, ...args], { encoding: 'utf8' })
          .trim()
          .split('\n');
    };

    afterEach(() => {
      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    const v2 = () => wrapper('2.117.0');
    const v3 = () => wrapper('3.0.0');
    const db = ['--db-url', url];

    describe.each([
      ['2.x', v2],
      ['3.x', v3],
    ])('on %s', (_label, make) => {
      it.each([
        [
          ['db', 'push', '--linked'],
          ['db', 'push', ...db],
        ],
        [
          ['db', 'push', '--linked=true'],
          ['db', 'push', ...db],
        ],
        [
          ['migration', 'fetch', '--linked'],
          ['migration', 'fetch', ...db],
        ],
        [
          ['migration', 'up', '--linked'],
          ['migration', 'up', ...db],
        ],
        [
          ['db', 'diff', '--linked', '-f', 'x'],
          ['db', 'diff', '-f', 'x', ...db],
        ],
        [
          [
            'migration',
            'repair',
            '--linked',
            '20240101000000',
            '--status',
            'applied',
          ],
          [
            'migration',
            'repair',
            '20240101000000',
            '--status',
            'applied',
            ...db,
          ],
        ],
        [
          ['db', 'push', '--linked', '--dry-run', '-p', 'pw'],
          ['db', 'push', '--dry-run', '-p', 'pw', ...db],
        ],
      ])('rewrites %j', (input, expected) => {
        expect(make()(...input)).toEqual(expected);
      });

      it.each([
        ['migration', 'up'],
        ['db', 'diff', '-f', 'x'],
        ['db', 'push', '--db-url', 'postgresql://other/db'],
        ['db', 'push', '--db-url=postgresql://other/db'],
        ['db', 'push', '--local'],
        ['db', 'push', '--local=true'],
        ['db', 'push', '--local=false'],
        ['db', 'push', '--remote=postgresql://other/db'],
        ['db', 'push', '--remote', 'postgresql://other/db'],
        ['status', '--linked'],
        ['db', 'reset', '--linked'],
      ])('leaves %j untouched', (...args) => {
        expect(make()(...args)).toEqual(args);
      });
    });

    describe('2.x only', () => {
      it.each([
        [
          ['db', 'push'],
          ['db', 'push', ...db],
        ],
        [
          ['db', 'pull'],
          ['db', 'pull', ...db],
        ],
        [
          ['db', 'dump', '-f', 'x.sql'],
          ['db', 'dump', '-f', 'x.sql', ...db],
        ],
        [
          ['migration', 'list'],
          ['migration', 'list', ...db],
        ],
        [
          ['migration', 'fetch'],
          ['migration', 'fetch', ...db],
        ],
        [
          ['migration', 'repair', '20240101000000', '--status', 'applied'],
          [
            'migration',
            'repair',
            '20240101000000',
            '--status',
            'applied',
            ...db,
          ],
        ],
      ])('rewrites bare %j', (input, expected) => {
        expect(v2()(...input)).toEqual(expected);
      });

      it.each([
        ['db', 'push', '--remote'],
        ['db', 'push', `--remote=${ref}`],
        ['migration', 'list', '--remote'],
        ['db', 'push', '--project-ref', ref],
      ])('leaves %j untouched', (...args) => {
        expect(v2()(...args)).toEqual(args);
      });
    });

    describe('3.x only', () => {
      it.each([
        ['db', 'push'],
        ['db', 'pull'],
        ['db', 'dump'],
        ['migration', 'list'],
        ['migration', 'fetch'],
        ['migration', 'repair', '20240101000000', '--status', 'applied'],
      ])('leaves bare %j untouched', (...args) => {
        expect(v3()(...args)).toEqual(args);
      });

      it.each([
        [
          ['db', 'push', '--remote'],
          ['db', 'push', ...db],
        ],
        [
          ['migration', 'list', '--remote'],
          ['migration', 'list', ...db],
        ],
        [
          ['db', 'push', `--remote=${ref}`],
          ['db', 'push', ...db],
        ],
        [
          ['db', 'push', '--remote=true'],
          ['db', 'push', ...db],
        ],
        [
          ['db', 'push', '--remote', ref],
          ['db', 'push', ...db],
        ],
        [
          ['db', 'push', '--remote', ref, '--dry-run'],
          ['db', 'push', '--dry-run', ...db],
        ],
        [
          [
            'migration',
            'repair',
            '--remote',
            '20240101000000',
            '--status',
            'applied',
          ],
          [
            'migration',
            'repair',
            '20240101000000',
            '--status',
            'applied',
            ...db,
          ],
        ],
        [
          ['db', 'pull', '--remote', 'init'],
          ['db', 'pull', 'init', ...db],
        ],
        [
          ['migration', 'repair', '--remote', 'true', '20240101000000'],
          ['migration', 'repair', '20240101000000', ...db],
        ],
        [
          ['db', 'pull', 'init', '--remote', ref],
          ['db', 'pull', 'init', ...db],
        ],
        [
          ['db', 'pull', '--remote', ref, 'init'],
          ['db', 'pull', 'init', ...db],
        ],
        [
          ['db', 'pull', 'init', '--schema', 'public', '--remote', ref],
          ['db', 'pull', 'init', '--schema', 'public', ...db],
        ],
        [
          ['db', 'push', '--project-ref', ref],
          ['db', 'push', ...db],
        ],
        [
          ['db', 'push', `--project-ref=${ref}`],
          ['db', 'push', ...db],
        ],
      ])('rewrites %j', (input, expected) => {
        expect(v3()(...input)).toEqual(expected);
      });

      it.each([
        ['db', 'push', '--remote=otherref'],
        ['db', 'push', '--remote', 'otherref'],
        ['db', 'push', '--remote=false'],
        ['migration', 'list', '--remote', 'otherref'],
        ['db', 'push', '--project-ref', 'otherref'],
        ['db', 'push', '--project-ref=otherref'],
        ['db', 'push', '--remote', '--db-url', 'postgresql://other/db'],
        ['db', 'pull', 'init', '--remote', 'otherref'],
      ])('leaves %j untouched', (...args) => {
        expect(v3()(...args)).toEqual(args);
      });
    });
  });

  it('forces the native DNS resolver on link when a hosted platform is present', () => {
    const script = buildServiceWrapperScript(
      '/usr/bin/supabase',
      [],
      undefined,
      true
    );
    expect(script).toContain('if [ "$1" = "link" ]');
    expect(script).toContain('!= *" --dns-resolver "*');
    expect(script).toContain('link "$@" --dns-resolver native');
  });

  it('leaves link untouched when there is no hosted platform', () => {
    const script = buildServiceWrapperScript(
      '/usr/bin/supabase',
      [],
      '/work/supabase/.temp/pooler-url'
    );
    expect(script).not.toContain('--dns-resolver');
    expect(script).not.toContain('"$1" = "link"');
  });
});

describe('buildSupabaseStartCommand', () => {
  it('starts everything when no include list is given', () => {
    expect(buildSupabaseStartCommand(undefined)).toBe('supabase start');
  });

  it('excludes every optional service for an empty list (database only)', () => {
    const command = buildSupabaseStartCommand([]);
    expect(command).toBe(
      `supabase start -x ${ALL_SUPABASE_SERVICES.join(',')}`
    );
  });

  it('excludes every service not in the include list', () => {
    const command = buildSupabaseStartCommand(['kong', 'postgrest']);
    expect(command.startsWith('supabase start -x ')).toBe(true);
    const excluded = command.replace('supabase start -x ', '').split(',');
    expect(excluded).not.toContain('kong');
    expect(excluded).not.toContain('postgrest');
    expect(excluded).toHaveLength(ALL_SUPABASE_SERVICES.length - 2);
  });
});

describe('installSupabaseCli release path', () => {
  function fakeSandbox(versionResult: {
    ok: boolean;
    stdout: string;
    stderr: string;
  }) {
    const commands: string[] = [];
    const sandbox = {
      runShellAsRoot: async (command: string) => {
        commands.push(command);
        return command === '/usr/bin/supabase --version'
          ? { exitCode: 0, ...versionResult }
          : { ok: true, exitCode: 0, stdout: '', stderr: '' };
      },
    } as unknown as DockerSandbox;
    return { sandbox, commands };
  }

  it('returns the version the installed binary reports', async () => {
    const { sandbox, commands } = fakeSandbox({
      ok: true,
      stdout: '3.7.0-beta.9\n',
      stderr: '',
    });
    await expect(installSupabaseCli(sandbox, '3.7.0')).resolves.toBe(
      '3.7.0-beta.9'
    );
    expect(commands.at(-1)).toBe('/usr/bin/supabase --version');
  });

  it('throws when the binary prints no version', async () => {
    const { sandbox } = fakeSandbox({ ok: true, stdout: '\n', stderr: '' });
    await expect(installSupabaseCli(sandbox, '3.7.0')).rejects.toThrow(
      'supabase --version failed after installing v3.7.0: no output'
    );
  });

  it('throws when the binary prints something other than a plain version', async () => {
    const { sandbox } = fakeSandbox({
      ok: true,
      stdout: 'v3.7.0\n',
      stderr: '',
    });
    await expect(installSupabaseCli(sandbox, '3.7.0')).rejects.toThrow(
      'supabase --version printed "v3.7.0" after installing v3.7.0'
    );
  });

  it('names the requested version when the version command fails', async () => {
    const { sandbox } = fakeSandbox({
      ok: false,
      stdout: '',
      stderr: 'exec format error\n',
    });
    await expect(installSupabaseCli(sandbox, '3.7.0')).rejects.toThrow(
      'supabase --version failed after installing v3.7.0: exec format error'
    );
  });
});

describe('startSupabaseProject retries', () => {
  const ok = { ok: true, exitCode: 0, stdout: '', stderr: '' };
  const pullLimited = {
    ok: false,
    exitCode: 1,
    stdout: '',
    stderr:
      'failed to pull docker image: Error response from daemon: toomanyrequests: Rate exceeded',
  };
  // A local-stack boot timeout: coreutils `timeout` exits 124 (TERM) or 137
  // (KILL escalation). Points at a wedged service, not a registry blip.
  const bootTimeout = {
    ok: false,
    exitCode: 124,
    stdout: '',
    stderr: 'starting...\n[command timed out after 600s and was terminated]',
  };

  /**
   * A sandbox whose `supabase start` returns `startResult` for the first
   * `failures` starts, then succeeds. `failures` of Infinity fails forever.
   */
  function fakeSandbox(failures: number, startResult = pullLimited) {
    const commands: string[] = [];
    const sandbox = {
      runShell: async (command: string) => {
        commands.push(command);
        if (!command.startsWith('supabase start')) return ok;
        const startsSoFar = commands.filter((c) =>
          c.startsWith('supabase start')
        ).length;
        return startsSoFar <= failures ? startResult : ok;
      },
    } as unknown as DockerSandbox;
    return { sandbox, commands };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns without retrying when the first start succeeds', async () => {
    const { sandbox, commands } = fakeSandbox(0);
    await startSupabaseProject(sandbox);
    expect(commands).toEqual(['supabase start']);
  });

  it('stops the partial stack and retries on a transient pull failure', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { sandbox, commands } = fakeSandbox(1);

    const started = startSupabaseProject(sandbox);
    await vi.runAllTimersAsync();
    await started;

    expect(commands).toEqual([
      'supabase start',
      'supabase stop --no-backup',
      'supabase start',
    ]);
  });

  it('throws the original error once the backoff schedule is exhausted', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { sandbox, commands } = fakeSandbox(Number.POSITIVE_INFINITY);

    const started = startSupabaseProject(sandbox);
    // Surface the rejection before asserting so the timer loop can't race it.
    const outcome = started.catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    const err = await outcome;

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('[supabase start] failed:');
    expect((err as Error).message).toContain('toomanyrequests');
    // 1 initial + 3 retries, with a stop between each pair of starts.
    expect(commands.filter((c) => c.startsWith('supabase start'))).toHaveLength(
      4
    );
    expect(
      commands.filter((c) => c === 'supabase stop --no-backup')
    ).toHaveLength(3);
  });

  it('does not retry a local-stack boot timeout', async () => {
    const { sandbox, commands } = fakeSandbox(
      Number.POSITIVE_INFINITY,
      bootTimeout
    );

    await expect(startSupabaseProject(sandbox)).rejects.toThrow(
      '[supabase start] failed:'
    );
    // A timeout means a service is wedged; re-running would waste the full
    // boot timeout again, so it fails after the very first attempt with no
    // stop/retry in between.
    expect(commands).toEqual(['supabase start']);
  });
});

describe('computeExcludedServices', () => {
  it('inverts the include list preserving canonical order', () => {
    const excluded = computeExcludedServices(['gotrue', 'kong', 'postgrest']);
    expect(excluded).toEqual(
      ALL_SUPABASE_SERVICES.filter(
        (service) => !['gotrue', 'kong', 'postgrest'].includes(service)
      )
    );
  });

  it('returns empty when everything is included', () => {
    expect(computeExcludedServices(ALL_SUPABASE_SERVICES)).toEqual([]);
  });

  it('excludes nothing when omitted, but everything for an explicit empty list', () => {
    expect(computeExcludedServices(undefined)).toEqual([]);
    expect(computeExcludedServices([])).toEqual([...ALL_SUPABASE_SERVICES]);
  });

  it('rejects unknown services with the valid list in the message', () => {
    expect(() => computeExcludedServices(['auth'])).toThrowError(
      /invalid Supabase services: auth \(valid: gotrue/
    );
  });
});

describe('services frontmatter → computeExcludedServices (regression)', () => {
  // Frontmatter token normalization folds underscores to hyphens for the enum
  // dimensions (product/topic), but the same normalizer must NOT touch
  // `services` — those are real CLI service ids (postgres-meta, storage-api,
  // edge-runtime) that must match the Supabase service names verbatim:
  // https://github.com/supabase/supabase/blob/d71717585e1b0fcadcdc03546211a7bfbdbe0959/apps/docs/spec/cli_v1_commands.yaml#L584
  const buildMarkdown = (services: string) =>
    [
      '---',
      'stage: build',
      'interface: cli',
      'preinstallCli: true',
      'startLocalStack: false',
      'product: [database]',
      'topic: [migrations]',
      `services: ${services}`,
      '---',
      'body',
    ].join('\n');

  it('preserves hyphens so parsed services match the Supabase service names', () => {
    const { metadata } = parseEvalMarkdown(
      buildMarkdown('[postgres-meta, storage-api, edge-runtime, gotrue]')
    );

    // Folding to postgres_meta / storage_api / edge_runtime would break the
    // match in computeExcludedServices and throw at sandbox startup.
    expect(metadata.services).toEqual([
      'postgres-meta',
      'storage-api',
      'edge-runtime',
      'gotrue',
    ]);

    expect(() => computeExcludedServices(metadata.services)).not.toThrow();
    const excluded = computeExcludedServices(metadata.services);
    expect(excluded).not.toContain('postgres-meta');
    expect(excluded).not.toContain('storage-api');
    expect(excluded).not.toContain('edge-runtime');
    expect(excluded).not.toContain('gotrue');
  });

  it('still trims and lowercases hyphenated service ids', () => {
    const { metadata } = parseEvalMarkdown(
      buildMarkdown("[' Postgres-Meta ']")
    );
    expect(metadata.services).toEqual(['postgres-meta']);
  });
});

describe('interface frontmatter', () => {
  const buildMarkdown = (interfaceLine: string) =>
    [
      '---',
      'stage: resolve',
      interfaceLine,
      'product: database',
      'topic: migrations',
      '---',
      'Fix it.',
    ]
      .filter(Boolean)
      .join('\n');

  it('parses each supported interface', () => {
    expect(
      parseEvalMarkdown(
        buildMarkdown(
          'interface: cli\npreinstallCli: true\nstartLocalStack: false'
        )
      ).metadata.interface
    ).toBe('cli');
    expect(
      parseEvalMarkdown(buildMarkdown('interface: mcp')).metadata.interface
    ).toBe('mcp');
    expect(
      parseEvalMarkdown(buildMarkdown('interface: rest')).metadata.interface
    ).toBe('rest');
  });

  it('rejects a scenario with no interface, naming the source file', () => {
    expect(() =>
      parseEvalMarkdown(buildMarkdown(''), 'evals/some-scenario/PROMPT.md')
    ).toThrow(/evals\/some-scenario\/PROMPT\.md.*interface/s);
  });

  it('rejects an unknown interface', () => {
    expect(() =>
      parseEvalMarkdown(buildMarkdown('interface: unknown'))
    ).toThrow(/interface/);
  });
});

describe('cliVersion frontmatter', () => {
  it('accepts a pinned semantic version', () => {
    const { metadata } = parseEvalMarkdown(
      [
        '---',
        'stage: resolve',
        'interface: cli',
        'preinstallCli: true',
        'startLocalStack: false',
        'cliVersion: 2.109.1',
        'product: database',
        'topic: migrations',
        '---',
        'Fix it.',
      ].join('\n')
    );

    expect(metadata.cliVersion).toBe('2.109.1');
  });

  it('rejects a non-semver CLI version', () => {
    expect(() =>
      parseEvalMarkdown(
        [
          '---',
          'stage: resolve',
          'interface: cli',
          'preinstallCli: true',
          'startLocalStack: false',
          'cliVersion: latest',
          'product: database',
          'topic: migrations',
          '---',
          'Fix it.',
        ].join('\n')
      )
    ).toThrow();
  });
});

describe('skills frontmatter', () => {
  const buildMarkdown = (extra: string) =>
    [
      '---',
      'stage: build',
      'interface: cli',
      'preinstallCli: true',
      'startLocalStack: false',
      'product: [database]',
      'topic: [sdk]',
      extra,
      '---',
      'body',
    ].join('\n');

  it('preserves hyphenated skill directory names', () => {
    const { metadata } = parseEvalMarkdown(
      buildMarkdown('skills: [supabase, supabase-postgres-best-practices]')
    );
    expect(metadata.skills).toEqual([
      'supabase',
      'supabase-postgres-best-practices',
    ]);
  });

  it('parses an empty override distinctly from an omitted key', () => {
    const overridden = parseEvalMarkdown(buildMarkdown('skills: []'));
    expect(overridden.metadata.skills).toEqual([]);

    const omitted = parseEvalMarkdown(buildMarkdown(''));
    expect(omitted.metadata.skills).toBeUndefined();
  });
});

describe('needsDocker frontmatter', () => {
  const buildMarkdown = (extra: string) =>
    [
      '---',
      'stage: build',
      'interface: cli',
      'preinstallCli: true',
      'startLocalStack: false',
      'product: [database]',
      'topic: [sdk]',
      extra,
      '---',
      'body',
    ].join('\n');

  it('accepts a real boolean true and false', () => {
    expect(
      parseEvalMarkdown(buildMarkdown('needsDocker: true')).metadata.needsDocker
    ).toBe(true);
    expect(
      parseEvalMarkdown(buildMarkdown('needsDocker: false')).metadata
        .needsDocker
    ).toBe(false);
  });

  it('accepts a quoted string form via z.stringbool()', () => {
    expect(
      parseEvalMarkdown(buildMarkdown('needsDocker: "false"')).metadata
        .needsDocker
    ).toBe(false);
  });

  it('defaults to undefined when omitted', () => {
    expect(
      parseEvalMarkdown(buildMarkdown('')).metadata.needsDocker
    ).toBeUndefined();
  });
});

describe('resolveSandboxPath', () => {
  it('accepts and normalizes relative paths', () => {
    expect(resolveSandboxPath('a/b.txt')).toBe('a/b.txt');
    expect(resolveSandboxPath('./a//b.txt')).toBe('a/b.txt');
    expect(resolveSandboxPath('a/../b.txt')).toBe('b.txt');
  });

  it('rejects absolute, empty, and escaping paths', () => {
    expect(() => resolveSandboxPath('/etc/passwd')).toThrowError(/relative/);
    expect(() => resolveSandboxPath('')).toThrowError(/relative/);
    expect(() => resolveSandboxPath('..')).toThrowError(/escapes/);
    expect(() => resolveSandboxPath('../x')).toThrowError(/escapes/);
    expect(() => resolveSandboxPath('a/../../x')).toThrowError(/escapes/);
  });
});

describe('truncateOutput', () => {
  it('passes short output through untouched', () => {
    expect(truncateOutput('hello')).toBe('hello');
  });

  it('keeps head and tail of oversized output with a marker', () => {
    const output = `${'a'.repeat(20_000)}TAIL`;
    const truncated = truncateOutput(output);
    expect(truncated.length).toBeLessThan(output.length);
    expect(truncated.startsWith('aaa')).toBe(true);
    expect(truncated.endsWith('TAIL')).toBe(true);
    expect(truncated).toContain('...[truncated');
  });
});

describe('wrapSelectAsJson', () => {
  it('wraps a SELECT in a json_agg subquery', () => {
    expect(wrapSelectAsJson('select 1 as one')).toBe(
      "select coalesce(json_agg(t), '[]'::json) from (select 1 as one) t;"
    );
  });

  it('strips a trailing semicolon so the subquery stays valid', () => {
    expect(wrapSelectAsJson('select 1 as one; ')).toBe(
      "select coalesce(json_agg(t), '[]'::json) from (select 1 as one) t;"
    );
  });
});

describe('proxyCaArgs', () => {
  it('forwards CA vars and mounts each bundle once', () => {
    // Any existing file stands in for the CA bundle.
    const bundle = new URL(import.meta.url).pathname;
    expect(
      proxyCaArgs({
        NODE_EXTRA_CA_CERTS: bundle,
        NODE_USE_SYSTEM_CA: '1',
        SSL_CERT_FILE: bundle,
      })
    ).toEqual([
      '--env',
      `NODE_EXTRA_CA_CERTS=${bundle}`,
      '--env',
      'NODE_USE_SYSTEM_CA=1',
      '--env',
      `SSL_CERT_FILE=${bundle}`,
      '--volume',
      `${bundle}:${bundle}:ro`,
    ]);
  });

  it('adds nothing when CA vars are unset', () => {
    expect(proxyCaArgs({})).toEqual([]);
  });
});

describe('envArgs', () => {
  it('emits an --env pair per entry', () => {
    expect(
      envArgs({ SUPABASE_EXPERIMENTAL_STACK: '1', EVAL_FLAG: 'a=b c' })
    ).toEqual([
      '--env',
      'SUPABASE_EXPERIMENTAL_STACK=1',
      '--env',
      'EVAL_FLAG=a=b c',
    ]);
  });

  it('adds nothing when env is empty or omitted', () => {
    expect(envArgs({})).toEqual([]);
    expect(envArgs()).toEqual([]);
  });
});

describe('assertAgentResolves', () => {
  /** Answers `command -v` with a fixed path per shell kind and records commands. */
  function fakeSandbox(resolved: { plain: string; login: string }) {
    const commands: string[] = [];
    const sandbox = {
      runShell: async (command: string) => {
        commands.push(command);
        const stdout = command.startsWith('bash -lc ')
          ? resolved.login
          : resolved.plain;
        return {
          ok: stdout !== '',
          exitCode: stdout ? 0 : 1,
          stdout,
          stderr: '',
        };
      },
    };
    return { sandbox, commands };
  }

  it('probes both a plain and a login shell as the agent', async () => {
    const shim = '/usr/local/sbin/supabase';
    const { sandbox, commands } = fakeSandbox({ plain: shim, login: shim });
    await assertAgentResolves(sandbox, 'supabase', shim);
    expect(commands).toEqual([
      'command -v supabase',
      "bash -lc 'command -v supabase'",
    ]);
  });

  it('fails when a login shell resolves past the shim', async () => {
    const { sandbox } = fakeSandbox({
      plain: '/usr/local/sbin/supabase\n',
      login: '/usr/bin/supabase\n',
    });
    await expect(
      assertAgentResolves(sandbox, 'supabase', '/usr/local/sbin/supabase')
    ).rejects.toThrow(
      '`supabase` resolves to "/usr/bin/supabase" in the agent\'s login shell; expected "/usr/local/sbin/supabase"'
    );
  });

  it('fails when a login shell cannot find the shim at all', async () => {
    const { sandbox } = fakeSandbox({
      plain: '/usr/local/sbin/docker',
      login: '',
    });
    await expect(
      assertAgentResolves(sandbox, 'docker', '/usr/local/sbin/docker')
    ).rejects.toThrow(/resolves to "" in the agent's login shell/);
  });

  it('accepts an absent binary when expecting nothing', async () => {
    const { sandbox } = fakeSandbox({ plain: '', login: '' });
    await expect(
      assertAgentResolves(sandbox, 'docker', null)
    ).resolves.toBeUndefined();
  });

  it('fails when a binary expected absent is found', async () => {
    const { sandbox } = fakeSandbox({ plain: '', login: '/usr/bin/docker' });
    await expect(assertAgentResolves(sandbox, 'docker', null)).rejects.toThrow(
      '`docker` resolves to "/usr/bin/docker" in the agent\'s login shell; expected nothing'
    );
  });
});

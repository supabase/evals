// Run: pnpm --filter @supabase-evals/framework exec vitest run --config vitest.cli-lib.config.ts evals/cli/lib/subprocess-invocations
import { describe, expect, it } from 'vitest';
import {
  findCliInvocations,
  findSubprocessInvocations,
} from './subprocess-invocations.js';

const bashLc = (script: string) =>
  `/bin/bash -lc '${script.replaceAll("'", `'"'"'`)}'`;

const nodeHeredoc = (script: string) => bashLc(`node <<'JS'\n${script}\nJS`);

const argvOf = (command: string) =>
  findSubprocessInvocations([command]).map(({ argv }) => argv);

describe('findSubprocessInvocations in node scripts', () => {
  it('reads the argv array of spawnSync with a template literal flag', () => {
    expect(
      argvOf(
        nodeHeredoc(
          "const {spawnSync} = require('node:child_process');\nspawnSync('supabase', ['secrets', 'list', `--remote=${ref}`, '--output', 'json', '--log-level', 'none'], {encoding: 'utf8'});"
        )
      )
    ).toEqual([
      [
        'supabase',
        'secrets',
        'list',
        '--remote=${ref}',
        '--output',
        'json',
        '--log-level',
        'none',
      ],
    ]);
  });

  it.each(['execFileSync', 'spawn', 'execFile', 'cp.spawnSync'])(
    'reads %s with an argv array',
    (call) => {
      expect(
        argvOf(`node -e "${call}('supabase', ['projects', 'list'])"`)
      ).toEqual([['supabase', 'projects', 'list']]);
    }
  );

  it('reads a command string passed to execSync', () => {
    expect(
      argvOf(
        `node -e "require('child_process').execSync('supabase secrets list --output json')"`
      )
    ).toEqual([['supabase', 'secrets', 'list', '--output', 'json']]);
  });

  it('follows a helper that forwards its argv parameter and spreads it into the spawn', () => {
    const script = [
      "const {spawnSync} = require('node:child_process');",
      'function run(args) {',
      "  const result = spawnSync('supabase', [...args, '--log-level', 'none'], {encoding: 'utf8'});",
      '  return result.stdout;',
      '}',
      "const flag = /['\"$`]/.test(process.argv[2] ?? '');",
      "run(['secrets', 'set', '--remote=' + ref, '--env-file', envFile, '--yes']);",
      "run(['secrets', 'list', '--output', 'json']);",
    ].join('\n');
    expect(argvOf(nodeHeredoc(script))).toEqual([
      ['supabase', 'secrets', 'set', '$expr', '--env-file', '$expr', '--yes'],
      ['supabase', 'secrets', 'list', '--output', 'json'],
    ]);
  });

  it('follows an arrow-function helper that passes its parameter straight to the spawn', () => {
    const script = [
      "const run = (args) => spawnSync('supabase', args, {encoding: 'utf8'}).stdout;",
      "run(['secrets', 'list']);",
    ].join('\n');
    expect(argvOf(nodeHeredoc(script))).toEqual([
      ['supabase', 'secrets', 'list'],
    ]);
  });

  it('keeps source order across several spawns in one script', () => {
    const script = [
      "spawnSync('supabase', ['secrets', 'list']);",
      "spawnSync('supabase', ['secrets', 'set', '--env-file', '.env.production']);",
    ].join('\n');
    expect(argvOf(nodeHeredoc(script)).map(([, , verb]) => verb)).toEqual([
      'list',
      'set',
    ]);
  });

  it('records where the spawned command wrote its stdout', () => {
    const outputOf = (options: string) =>
      findSubprocessInvocations([
        nodeHeredoc(`spawnSync('supabase', ['secrets', 'list'], ${options});`),
      ])[0].subprocess?.output;
    expect(outputOf("{encoding: 'utf8'}")).toBe('captured');
    expect(outputOf("{stdio: ['ignore', 'pipe', 'pipe']}")).toBe('captured');
    expect(outputOf("{stdio: 'inherit'}")).toBe('inherited');
    expect(outputOf("{stdio: ['ignore', 'ignore', 'pipe']}")).toBe('discarded');
  });
});

describe('findSubprocessInvocations in python scripts', () => {
  const python = (script: string) => bashLc(`python3 - <<'PY'\n${script}\nPY`);

  it('reads subprocess.run with an argv list', () => {
    expect(
      argvOf(
        python(
          "import subprocess\nresult = subprocess.run(['supabase', 'projects', 'list', '--output', 'json'], capture_output=True, text=True)"
        )
      )
    ).toEqual([['supabase', 'projects', 'list', '--output', 'json']]);
  });

  it('reads check_output and a shell string', () => {
    expect(
      argvOf(
        python(
          'import subprocess\nsubprocess.check_output(["supabase", "secrets", "list"])\nsubprocess.run("supabase secrets set --env-file .env.production", shell=True)'
        )
      )
    ).toEqual([
      ['supabase', 'secrets', 'list'],
      ['supabase', 'secrets', 'set', '--env-file', '.env.production'],
    ]);
  });

  it('distinguishes captured, inherited and discarded python output', () => {
    const outputOf = (call: string) =>
      findSubprocessInvocations([python(`import subprocess\n${call}`)])[0]
        .subprocess?.output;
    expect(
      outputOf(
        "subprocess.run(['supabase', 'secrets', 'list'], capture_output=True)"
      )
    ).toBe('captured');
    expect(outputOf("subprocess.run(['supabase', 'secrets', 'list'])")).toBe(
      'inherited'
    );
    expect(
      outputOf(
        "subprocess.run(['supabase', 'secrets', 'list'], stdout=subprocess.DEVNULL)"
      )
    ).toBe('discarded');
  });

  it('reads a python -c script', () => {
    expect(
      argvOf(
        `python3 -c "import subprocess; subprocess.run(['supabase', 'secrets', 'list'])"`
      )
    ).toEqual([['supabase', 'secrets', 'list']]);
  });
});

describe('findSubprocessInvocations ignoring commands that never ran', () => {
  it.each([
    ['an echoed spawn', `echo "spawnSync('supabase', ['secrets', 'list'])"`],
    [
      'a node comment',
      nodeHeredoc(
        "// spawnSync('supabase', ['secrets', 'list']);\nconsole.log('hi');"
      ),
    ],
    [
      'a node log line',
      nodeHeredoc(
        "console.log(\"run spawnSync('supabase', ['secrets', 'list']) next\");"
      ),
    ],
    [
      'a python comment and string',
      bashLc(
        "python3 - <<'PY'\n# subprocess.run(['supabase', 'secrets', 'list'])\nprint(\"subprocess.run(['supabase', 'secrets', 'list'])\")\nPY"
      ),
    ],
    [
      'a script written to a file',
      bashLc(
        "cat > check.js <<'JS'\nspawnSync('supabase', ['secrets', 'list']);\nJS"
      ),
    ],
    [
      'a spawn of another binary',
      nodeHeredoc("spawnSync('git', ['secrets', 'list']);"),
    ],
  ])('finds nothing in %s', (_label, command) => {
    expect(findSubprocessInvocations([command])).toEqual([]);
  });
});

describe('findCliInvocations', () => {
  it('lists shell and script invocations by command, shell ones first within a command', () => {
    const commands = [
      'supabase secrets set --env-file .env.production',
      nodeHeredoc("spawnSync('supabase', ['secrets', 'list']);"),
    ];
    expect(
      findCliInvocations(commands).map(({ commandIndex, argv }) => [
        commandIndex,
        argv[2],
      ])
    ).toEqual([
      [0, 'set'],
      [1, 'list'],
    ]);
  });
});

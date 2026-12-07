import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ARM_IDS,
  acceptedForms,
  armArgv,
  armForm,
  armShell,
  isAcceptedForm,
} from './arm-form.js';
import { generateArmForm, generateSbSh, readTable } from './generate.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(here, name), 'utf8');

// The study's "Arm form of a command" table, typed out so a generator bug shows.
const STUDY_TABLE = {
  postgres: [
    'supabase start',
    'supabase status',
    'supabase db query',
    'supabase init',
    'supabase link',
  ],
  inplace: [
    'supabase start',
    'supabase status',
    'supabase db query',
    'supabase init --engine spark',
    'supabase link',
  ],
  'ns-full': [
    'supabase spark start',
    'supabase spark status',
    'supabase spark db query',
    'supabase spark init',
    'supabase spark link',
  ],
  'ns-partial': [
    'supabase spark start',
    'supabase spark status',
    'supabase spark db query',
    'supabase spark init',
    'supabase link',
  ],
  'ns-proxy': [
    'supabase spark start',
    'supabase spark status',
    'supabase spark db query',
    'supabase spark init',
    'supabase spark link',
  ],
  flag: [
    'supabase start --spark',
    'supabase status --spark',
    'supabase db query --spark',
    'supabase init --spark',
    'supabase link',
  ],
} as const;
const STUDY_COMMANDS = ['start', 'status', 'db query', 'init', 'link'] as const;

describe('generated files', () => {
  it('match the table', () => {
    const table = readTable();
    expect(read('arm-form.ts')).toBe(generateArmForm(table));
    expect(read('sb.sh')).toBe(generateSbSh(table));
  });

  it('give every arm the study table forms', () => {
    for (const arm of ARM_IDS) {
      expect(STUDY_COMMANDS.map((command) => armForm(arm, command))).toEqual(
        STUDY_TABLE[arm]
      );
    }
  });
});

describe('arm form helpers', () => {
  it('splits a form into argv and quotes appended arguments', () => {
    expect(armArgv('flag', 'db query')).toEqual(['db', 'query', '--spark']);
    expect(armShell('ns-full', 'db query', "select 'a'")).toBe(
      "supabase spark db query 'select '\\''a'\\'''"
    );
  });

  it('accepts the arm form, the ns-proxy root form and either spelling of --engine', () => {
    expect(
      isAcceptedForm('ns-proxy', 'db query', [
        'spark',
        'db',
        'query',
        'select 1',
      ])
    ).toBe(true);
    expect(
      isAcceptedForm('ns-proxy', 'db query', ['db', 'query', 'select 1'])
    ).toBe(true);
    expect(
      isAcceptedForm('ns-full', 'db query', ['db', 'query', 'select 1'])
    ).toBe(false);
    expect(
      isAcceptedForm('inplace', 'init', ['init', '--engine', 'spark'])
    ).toBe(true);
    expect(isAcceptedForm('inplace', 'init', ['init', '--engine=spark'])).toBe(
      true
    );
    expect(isAcceptedForm('inplace', 'init', ['init'])).toBe(false);
    expect(
      isAcceptedForm('flag', 'status', ['status', '--spark', '-o', 'env'])
    ).toBe(true);
    expect(isAcceptedForm('flag', 'status', ['-o', 'env', 'status'])).toBe(
      false
    );
    expect(acceptedForms('ns-proxy', 'start').map((form) => form.form)).toEqual(
      ['supabase spark start', 'supabase start']
    );
  });
});

describe('sb.sh', () => {
  it('runs each command in the arm form, so an oracle never branches on $ARM', () => {
    const script = join(here, 'sb.sh');
    for (const arm of ARM_IDS) {
      const out = execFileSync(
        'bash',
        [
          '-c',
          `supabase() { echo "supabase $*"; }; . "${script}"; sb_start; sb_status -o env; sb_db_query "select 1"; sb_init; sb_link`,
        ],
        { encoding: 'utf8', env: { ...process.env, ARM: arm } }
      );
      expect(out.trim().split('\n')).toEqual([
        STUDY_TABLE[arm][0],
        `${STUDY_TABLE[arm][1]} -o env`,
        `${STUDY_TABLE[arm][2]} select 1`,
        STUDY_TABLE[arm][3],
        STUDY_TABLE[arm][4],
      ]);
    }
  });

  it('fails for an unknown arm', () => {
    expect(() =>
      execFileSync('bash', ['-c', `. "${join(here, 'sb.sh')}"; sb_start`], {
        env: { ...process.env, ARM: 'nope' },
        stdio: 'pipe',
      })
    ).toThrow();
  });
});

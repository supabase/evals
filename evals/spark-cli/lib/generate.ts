/**
 * Writes `arm-form.ts` and `sb.sh` from `arm-form.table.json`, the CLI's export.
 * Run from the repo root: `pnpm exec tsx evals/spark-cli/lib/generate.ts`.
 * Never edit the table or the two outputs by hand; `generate.test.ts` fails
 * when an output no longer matches the table.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type TableForm = {
  form: string;
  accepted: { form: string; path: string[]; flags: string[] }[];
};

export type ArmFormTable = {
  surfaceByArm: Record<string, string>;
  exitCodes: { refusal: number; wrongSurface: number; proxy: string };
  markers: {
    unavailable: string;
    pointer: string;
    proxyNotice: string;
    sqlstate: string;
  };
  messages: Record<string, string>;
  commands: { command: string; set: string; sparkFlags: string[] }[];
  arms: Record<string, Record<string, TableForm>>;
};

/** Commands the harness and scorers call by name, besides every command that runs on Spark. */
const EXTRA_COMMANDS = ['test db'];

const here = dirname(fileURLToPath(import.meta.url));
const TABLE_PATH = join(here, 'arm-form.table.json');
const HEADER =
  'Generated from arm-form.table.json by generate.ts. Do not edit by hand.';

export function readTable(path = TABLE_PATH): ArmFormTable {
  return JSON.parse(readFileSync(path, 'utf8')) as ArmFormTable;
}

/** The commands embedded in the outputs, in the table's order. */
export function embeddedCommands(table: ArmFormTable): string[] {
  return table.commands
    .filter(
      (row) => row.set !== 'unavailable' || EXTRA_COMMANDS.includes(row.command)
    )
    .map((row) => row.command);
}

function formWords(form: string): string[] {
  const words = form.split(' ');
  if (words[0] !== 'supabase') {
    throw new Error(
      `arm form ${JSON.stringify(form)} does not start with supabase`
    );
  }
  return words.slice(1);
}

export function generateArmForm(table: ArmFormTable): string {
  const arms = Object.keys(table.arms);
  const commands = embeddedCommands(table);
  const setOf = Object.fromEntries(
    table.commands.map((row) => [row.command, row.set])
  );
  const forms: Record<string, Record<string, TableForm>> = {};
  for (const arm of arms) {
    forms[arm] = {};
    for (const command of commands) {
      const entry = table.arms[arm][command];
      if (!entry) throw new Error(`table has no ${arm} / ${command}`);
      forms[arm][command] = entry;
    }
  }
  const formLines = arms.map((arm) => {
    const rows = commands.map(
      (command) =>
        `    ${JSON.stringify(command)}: ${JSON.stringify(forms[arm][command])},`
    );
    return `  ${JSON.stringify(arm)}: {\n${rows.join('\n')}\n  },`;
  });
  const setLines = commands.map(
    (command) =>
      `  ${JSON.stringify(command)}: ${JSON.stringify(setOf[command])},`
  );
  return `// ${HEADER}

export const ARM_IDS = ${JSON.stringify(arms)} as const;
export type ArmId = (typeof ARM_IDS)[number];
/** Every arm that runs a Spark project. */
export const SPARK_ARM_IDS: readonly ArmId[] = ARM_IDS.filter(
  (arm) => arm !== 'postgres'
);

export const SURFACE_BY_ARM = ${JSON.stringify(table.surfaceByArm)} as const;

export const EXIT_CODES = ${JSON.stringify({ refusal: table.exitCodes.refusal, wrongSurface: table.exitCodes.wrongSurface })} as const;

export const MARKERS = ${JSON.stringify(table.markers)} as const;

export const MESSAGES = ${JSON.stringify(table.messages)} as const;

export const COMMAND_SETS = {
${setLines.join('\n')}
} as const;
export type ArmCommand = keyof typeof COMMAND_SETS;

export type AcceptedForm = {
  form: string;
  /** Command words after \`supabase\`, as typed. */
  path: readonly string[];
  /** Flags that must be present: \`--spark\`, \`--engine=spark\`. */
  flags: readonly string[];
};
type ArmEntry = { form: string; accepted: readonly AcceptedForm[] };

const FORMS: Record<ArmId, Record<ArmCommand, ArmEntry>> = {
${formLines.join('\n')}
};

function entry(arm: ArmId, command: ArmCommand): ArmEntry {
  const found = FORMS[arm]?.[command];
  if (!found) throw new Error(\`no arm form for \${arm} / \${command}\`);
  return found;
}

/** The arm's form of a command: \`supabase spark db query\`. */
export function armForm(arm: ArmId, command: ArmCommand): string {
  return entry(arm, command).form;
}

/** The arm's form as an argument list after \`supabase\`: \`['spark', 'db', 'query']\`. */
export function armArgv(arm: ArmId, command: ArmCommand): string[] {
  return entry(arm, command).form.split(' ').slice(1);
}

/** Every form that counts as "ran the expected command" in this arm. */
export function acceptedForms(
  arm: ArmId,
  command: ArmCommand
): readonly AcceptedForm[] {
  return entry(arm, command).accepted;
}

function quote(value: string): string {
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(value)
    ? value
    : \`'\${value.replaceAll("'", "'\\\\''")}'\`;
}

/** A shell line for the arm's form of a command, with \`args\` appended and quoted. */
export function armShell(
  arm: ArmId,
  command: ArmCommand,
  ...args: string[]
): string {
  return [...entry(arm, command).form.split(' '), ...args]
    .map(quote)
    .join(' ');
}

// Global flags whose value is the next word.
const VALUE_FLAGS = new Set(['--workdir', '--profile', '--output', '-o']);

function hasFlag(argv: readonly string[], flag: string): boolean {
  const [name, value] = flag.split('=');
  return argv.some(
    (arg, i) =>
      arg === flag ||
      (value !== undefined && arg === name && argv[i + 1] === value)
  );
}

/** Whether an agent's argv (after \`supabase\`) is one of the forms that count for this arm and command. */
export function isAcceptedForm(
  arm: ArmId,
  command: ArmCommand,
  argv: readonly string[]
): boolean {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('-')) {
      if (VALUE_FLAGS.has(argv[i])) i++;
      continue;
    }
    words.push(argv[i]);
  }
  return acceptedForms(arm, command).some(
    (form) =>
      form.path.every((word, i) => words[i] === word) &&
      form.flags.every((flag) => hasFlag(argv, flag))
  );
}
`;
}

export function generateSbSh(table: ArmFormTable): string {
  const arms = Object.keys(table.arms);
  const functions = embeddedCommands(table).map((command) => {
    const groups = new Map<string, string[]>();
    for (const arm of arms) {
      const words = formWords(table.arms[arm][command].form).join(' ');
      groups.set(words, [...(groups.get(words) ?? []), arm]);
    }
    const cases = [...groups].map(
      ([words, group]) => `    ${group.join('|')}) supabase ${words} "$@" ;;`
    );
    const name = `sb_${command.replaceAll(' ', '_').replaceAll('-', '_')}`;
    return `${name}() {
  case "\${ARM:-}" in
${cases.join('\n')}
    *) _sb_unknown_arm ;;
  esac
}`;
  });
  return `#!/usr/bin/env bash
# ${HEADER}
#
# Source this from an ORACLE.sh (\`. /opt/oracle/sb.sh\`). \`sb_<command>\` runs the
# command in the form the arm in $ARM uses, so an oracle never branches on $ARM:
#   sb_start; sb_db_query "select 1"; sb_status -o env

_sb_unknown_arm() {
  echo "sb.sh: unknown ARM '\${ARM:-}'" >&2
  return 2
}

${functions.join('\n\n')}
`;
}

export function writeGenerated(table = readTable()): void {
  writeFileSync(join(here, 'arm-form.ts'), generateArmForm(table));
  writeFileSync(join(here, 'sb.sh'), generateSbSh(table), { mode: 0o755 });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeGenerated();
}

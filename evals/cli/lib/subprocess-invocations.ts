import { parse as shellQuoteParse } from 'shell-quote';
import {
  findSupabaseInvocations,
  type CommandEntry,
  type SubprocessOutput,
  type SupabaseInvocation,
} from './cli-invocations.js';
import { scopedCommandSegments, unwrapShell } from './detours.js';

type Language = 'js' | 'py';

type Token =
  | { kind: 'string'; value: string }
  | { kind: 'word'; text: string }
  | { kind: 'punct'; text: string };

type Script = { language: Language; text: string };

const INTERPRETERS: Record<string, Language> = {
  node: 'js',
  nodejs: 'js',
  bun: 'js',
  deno: 'js',
  tsx: 'js',
  python: 'py',
  python3: 'py',
};
const INLINE_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c']);
const JS_FILE_CALLS = new Set([
  'spawnSync',
  'execFileSync',
  'spawn',
  'execFile',
]);
const JS_SHELL_CALLS = new Set(['exec', 'execSync']);
const PY_SUBPROCESS_CALLS = new Set([
  'run',
  'call',
  'check_call',
  'check_output',
  'Popen',
]);
const PY_SHELL_CALLS = new Set(['system', 'popen']);
const STRING_PREFIX_RE = /^(?:[rbfu]|rb|br|fr|rf)$/i;
const WORD_RE = /[A-Za-z_$][\w$]*/y;
const HEREDOC_RE =
  /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_]\w*=/;
const STATEMENT_START_RE = /.*(?:;|&&|\|\||\||\()/s;
const PY_KEEPS_OUTPUT_RE =
  /capture_output|stdout\s*=\s*(?:subprocess\s*\.\s*)?PIPE/;
const UNKNOWN_ARG = '$expr';

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

const REGEX_PRECEDING_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of']);

/** Whether a `/` after `previous` opens a regex literal rather than dividing. */
function startsRegex(previous: Token | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === 'word') return REGEX_PRECEDING_WORDS.has(previous.text);
  return (
    previous.kind === 'punct' &&
    !/^[)\]}\d]$/.test(previous.text) &&
    previous.text !== '/regex/'
  );
}

/** Index just past the regex literal opening at `start`, flags included. */
function regexEnd(source: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < source.length && source[i] !== '\n') {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      i++;
      break;
    }
    i++;
  }
  while (/[a-z]/i.test(source[i] ?? '')) i++;
  return i;
}

function tokenize(source: string, language: Language): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const quotes = language === 'js' ? `'"\`` : `'"`;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (language === 'js' ? source.startsWith('//', i) : ch === '#') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
    } else if (language === 'js' && source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (
      language === 'js' &&
      ch === '/' &&
      startsRegex(tokens[tokens.length - 1])
    ) {
      i = regexEnd(source, i);
      tokens.push({ kind: 'punct', text: '/regex/' });
    } else if (quotes.includes(ch)) {
      const triple =
        language === 'py' && source.startsWith(ch.repeat(3), i)
          ? ch.repeat(3)
          : ch;
      let value = '';
      i += triple.length;
      while (i < source.length && !source.startsWith(triple, i)) {
        if (source[i] === '\\' && i + 1 < source.length) i++;
        value += source[i];
        i++;
      }
      i += triple.length;
      const prefix = tokens[tokens.length - 1];
      if (
        prefix?.kind === 'word' &&
        STRING_PREFIX_RE.test(prefix.text) &&
        language === 'py'
      ) {
        tokens.pop();
      }
      tokens.push({ kind: 'string', value });
    } else {
      WORD_RE.lastIndex = i;
      const word = WORD_RE.exec(source);
      if (word) {
        tokens.push({ kind: 'word', text: word[0] });
        i += word[0].length;
      } else {
        const arrow = source.startsWith('=>', i);
        tokens.push({ kind: 'punct', text: arrow ? '=>' : ch });
        i += arrow ? 2 : 1;
      }
    }
  }
  return tokens;
}

const isPunct = (token: Token | undefined, text: string): boolean =>
  token?.kind === 'punct' && token.text === text;

const OPENERS = new Set(['(', '[', '{']);
const CLOSERS = new Set([')', ']', '}']);

/** Index of the bracket closing the one at `open`, or the token count when it never closes. */
function closingIndex(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind !== 'punct') continue;
    if (OPENERS.has(token.text)) depth++;
    else if (CLOSERS.has(token.text) && --depth === 0) return i;
  }
  return tokens.length;
}

/** The elements of the array literal opening at `open`: a lone string literal is its value, anything else (a variable, a spread) is an unknown. */
function arrayElements(tokens: readonly Token[], open: number): string[] {
  const close = closingIndex(tokens, open);
  const elements: string[] = [];
  let current: Token[] = [];
  let depth = 0;
  const flush = () => {
    if (current.length === 0) return;
    elements.push(
      current.length === 1 && current[0].kind === 'string'
        ? current[0].value
        : UNKNOWN_ARG
    );
    current = [];
  };
  for (let i = open + 1; i < close; i++) {
    const token = tokens[i];
    if (token.kind === 'punct') {
      if (OPENERS.has(token.text)) depth++;
      else if (CLOSERS.has(token.text)) depth--;
      else if (token.text === ',' && depth === 0) {
        flush();
        continue;
      }
    }
    current.push(token);
  }
  flush();
  return elements;
}

const tokenText = (token: Token): string =>
  token.kind === 'string' ? token.value : token.text;

const isSupabaseBinary = (token: Token | undefined): boolean =>
  token?.kind === 'string' && basename(token.value) === 'supabase';

/** The parameter a spawn forwards as its argv: `args` in `spawnSync('supabase', args)` or `[...args, '--log-level', 'none']`. */
function forwardedParam(
  tokens: readonly Token[],
  start: number
): string | undefined {
  const first = tokens[start];
  if (first?.kind === 'word') return first.text;
  if (!isPunct(first, '[')) return undefined;
  const spread = tokens[start + 4];
  return isPunct(tokens[start + 1], '.') &&
    isPunct(tokens[start + 2], '.') &&
    isPunct(tokens[start + 3], '.') &&
    spread?.kind === 'word'
    ? spread.text
    : undefined;
}

/** Functions that forward their parameter as the argv of a spawned `supabase`, e.g. `function run(args) { spawnSync('supabase', args) }`, and the token indexes of those forwarding spawns. */
function findArgvHelpers(tokens: readonly Token[]): {
  helpers: Set<string>;
  forwarding: Set<number>;
} {
  const helpers = new Set<string>();
  const forwarding = new Set<number>();
  tokens.forEach((token, i) => {
    if (
      token.kind !== 'word' ||
      !JS_FILE_CALLS.has(token.text) ||
      !isPunct(tokens[i + 1], '(') ||
      !isSupabaseBinary(tokens[i + 2]) ||
      !isPunct(tokens[i + 3], ',')
    ) {
      return;
    }
    const param = forwardedParam(tokens, i + 4);
    if (param === undefined) return;
    forwarding.add(i);
    for (let j = i - 1; j >= 0; j--) {
      const fn = tokens[j];
      const name =
        fn.kind === 'word' && fn.text === 'function'
          ? declared(tokens[j + 1], tokens[j + 2], tokens[j + 3], param)
          : isPunct(fn, '=>')
            ? arrowOwner(tokens, j, param)
            : undefined;
      if (name !== undefined) {
        helpers.add(name);
        break;
      }
    }
  });
  return { helpers, forwarding };
}

function declared(
  name: Token | undefined,
  open: Token | undefined,
  param: Token | undefined,
  wanted: string
): string | undefined {
  return name?.kind === 'word' &&
    isPunct(open, '(') &&
    param?.kind === 'word' &&
    param.text === wanted
    ? name.text
    : undefined;
}

/** The binding name of the arrow function whose `=>` sits at `arrow`, when its first parameter is `wanted`. */
function arrowOwner(
  tokens: readonly Token[],
  arrow: number,
  wanted: string
): string | undefined {
  let open = arrow - 1;
  if (isPunct(tokens[open], ')')) {
    for (let depth = 0; open >= 0; open--) {
      if (isPunct(tokens[open], ')')) depth++;
      else if (isPunct(tokens[open], '(') && --depth === 0) break;
    }
    const first = tokens[open + 1];
    if (first?.kind !== 'word' || first.text !== wanted) return undefined;
    open--;
  } else {
    const only = tokens[open];
    if (only?.kind !== 'word' || only.text !== wanted) return undefined;
    open--;
  }
  const modifier = tokens[open];
  if (modifier?.kind === 'word' && modifier.text === 'async') open--;
  const name = tokens[open - 1];
  return isPunct(tokens[open], '=') && name?.kind === 'word'
    ? name.text
    : undefined;
}

type Spawn = { argv: string[]; output: SubprocessOutput };

function shellStringSpawns(command: string, output: SubprocessOutput): Spawn[] {
  return findSupabaseInvocations([command]).map(({ argv }) => ({
    argv,
    output,
  }));
}

function jsOutput(options: string): SubprocessOutput {
  const stdio =
    /stdio\s*:\s*\[\s*"[^"]*"\s*,\s*"([^"]*)"/.exec(options) ??
    /stdio\s*:\s*"([^"]*)"/.exec(options);
  if (stdio?.[1] === 'inherit') return 'inherited';
  return stdio?.[1] === 'ignore' ? 'discarded' : 'captured';
}

function pyOutput(call: string, options: string): SubprocessOutput {
  if (/stdout\s*=\s*(?:subprocess\s*\.\s*)?DEVNULL/.test(options))
    return 'discarded';
  return call === 'check_output' || PY_KEEPS_OUTPUT_RE.test(options)
    ? 'captured'
    : 'inherited';
}

function optionsText(
  tokens: readonly Token[],
  from: number,
  close: number
): string {
  return tokens
    .slice(from, close)
    .map((token) =>
      token.kind === 'string' ? JSON.stringify(token.value) : token.text
    )
    .join(' ');
}

/** The supabase commands one script runs as subprocesses, in source order; string literals are tokenized away, so a mention in a log message or comment never counts. */
function scriptSpawns(script: Script): Spawn[] {
  const tokens = tokenize(script.text, script.language);
  const { helpers, forwarding } =
    script.language === 'js'
      ? findArgvHelpers(tokens)
      : { helpers: new Set<string>(), forwarding: new Set<number>() };
  const spawns: Spawn[] = [];
  tokens.forEach((token, i) => {
    if (
      token.kind !== 'word' ||
      !isPunct(tokens[i + 1], '(') ||
      forwarding.has(i)
    ) {
      return;
    }
    const close = closingIndex(tokens, i + 1);
    const first = tokens[i + 2];
    const afterFirst = (end: number) => optionsText(tokens, end, close);

    if (helpers.has(token.text) && isPunct(first, '[')) {
      spawns.push({
        argv: ['supabase', ...arrayElements(tokens, i + 2)],
        output: 'captured',
      });
      return;
    }

    if (script.language === 'js') {
      if (JS_FILE_CALLS.has(token.text) && isSupabaseBinary(first)) {
        if (!isPunct(tokens[i + 3], ',') || !isPunct(tokens[i + 4], '['))
          return;
        const end = closingIndex(tokens, i + 4);
        spawns.push({
          argv: ['supabase', ...arrayElements(tokens, i + 4)],
          output: jsOutput(afterFirst(end + 1)),
        });
      } else if (
        (token.text === 'spawn' || token.text === 'spawnSync') &&
        isPunct(first, '[') &&
        isSupabaseBinary(tokens[i + 3])
      ) {
        const end = closingIndex(tokens, i + 2);
        spawns.push({
          argv: ['supabase', ...arrayElements(tokens, i + 2).slice(1)],
          output: jsOutput(afterFirst(end + 1)),
        });
      } else if (JS_SHELL_CALLS.has(token.text) && first?.kind === 'string') {
        spawns.push(...shellStringSpawns(first.value, 'captured'));
      }
      return;
    }

    const prefixed =
      isPunct(tokens[i - 1], '.') && tokens[i - 2]?.kind === 'word';
    const owner = prefixed ? tokenText(tokens[i - 2]) : undefined;
    if (
      (owner === 'subprocess' && PY_SUBPROCESS_CALLS.has(token.text)) ||
      (owner === undefined &&
        (token.text === 'Popen' || token.text === 'check_output'))
    ) {
      if (isPunct(first, '[') && isSupabaseBinary(tokens[i + 3])) {
        const end = closingIndex(tokens, i + 2);
        spawns.push({
          argv: ['supabase', ...arrayElements(tokens, i + 2).slice(1)],
          output: pyOutput(token.text, afterFirst(end + 1)),
        });
      } else if (first?.kind === 'string') {
        spawns.push(...shellStringSpawns(first.value, 'captured'));
      }
    } else if (
      owner === 'os' &&
      PY_SHELL_CALLS.has(token.text) &&
      first?.kind === 'string'
    ) {
      spawns.push(...shellStringSpawns(first.value, 'inherited'));
    }
  });
  return spawns;
}

function interpreterOf(words: readonly string[]): Language | undefined {
  const first = words.find((word) => !ENV_ASSIGNMENT_RE.test(word));
  return first === undefined ? undefined : INTERPRETERS[basename(first)];
}

function heredocScripts(command: string): Script[] {
  const body = unwrapShell(command);
  return [...body.matchAll(HEREDOC_RE)].flatMap((match) => {
    const lineStart = body.lastIndexOf('\n', match.index - 1) + 1;
    const statement = body
      .slice(lineStart, match.index)
      .replace(STATEMENT_START_RE, '');
    const language = interpreterOf(statement.trim().split(/\s+/));
    return language === undefined ? [] : [{ language, text: match[3] }];
  });
}

function inlineScripts(command: string): Script[] {
  return scopedCommandSegments(command).flatMap(({ segment }) => {
    let tokens;
    try {
      tokens = shellQuoteParse(segment, (key) => `$${key}`);
    } catch {
      return [];
    }
    const words = tokens.filter(
      (token): token is string => typeof token === 'string'
    );
    const language = interpreterOf(words);
    const flag = words.findIndex((word) => INLINE_FLAGS.has(word));
    return language === undefined ||
      flag === -1 ||
      words[flag + 1] === undefined
      ? []
      : [{ language, text: words[flag + 1] }];
  });
}

/** The `supabase` commands the agent ran from inside inline node or python scripts (`node -e`, `python3 - <<'PY'`, wrapped in `bash -lc` or not), in source order. A script that only names a command in a string, log line or comment spawns nothing. */
export function findSubprocessInvocations(
  commands: readonly (string | CommandEntry)[]
): SupabaseInvocation[] {
  return commands.flatMap((entry, commandIndex) => {
    const command = typeof entry === 'string' ? entry : entry.command;
    const scripts = [...inlineScripts(command), ...heredocScripts(command)];
    return scripts.flatMap((script) =>
      scriptSpawns(script).map(({ argv, output }) => ({
        commandIndex,
        argv,
        ...(typeof entry === 'string' || entry.cwd === undefined
          ? {}
          : { cwd: entry.cwd }),
        ...(typeof entry === 'string' || entry.at === undefined
          ? {}
          : { at: entry.at }),
        subprocess: { script: script.text, output },
      }))
    );
  });
}

/** Every `supabase` invocation, whether typed in the shell or spawned by an inline script; within one command, shell invocations come first. */
export function findCliInvocations(
  commands: readonly (string | CommandEntry)[],
  options: Parameters<typeof findSupabaseInvocations>[1] = {}
): SupabaseInvocation[] {
  const direct = findSupabaseInvocations(commands, options);
  const spawned = findSubprocessInvocations(commands);
  return [...direct, ...spawned].sort(
    (a, b) => a.commandIndex - b.commandIndex
  );
}

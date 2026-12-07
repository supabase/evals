import type { CheckResult } from './eval-metadata.js';
import type { ToolCallRecord } from './index.js';

const LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::1]',
  'host.docker.internal',
]);
const URL_RE = /\bhttps?:\/\/([^/\s'"`:?#]+|\[[^\]\s]+\])/gi;

function isLocal(host: string): boolean {
  return LOCAL_HOSTS.has(host.toLowerCase());
}

/** A command word in a shell script, its arguments, and the heredoc bodies it reads. */
export type ShellSegment = { words: string[]; heredocs: string[] };

/**
 * Splits a shell script into commands: quotes are honoured, so text inside a
 * string or a heredoc written to a file is never a command. `$( )` and
 * backticks are parsed as scripts of their own. Not a full shell grammar; it
 * only has to tell what is run from what is merely written.
 */
export function parseShell(script: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let current: ShellSegment = { words: [], heredocs: [] };
  let word = '';
  let inWord = false;
  const pending: Array<{ tag: string; dash: boolean; segment: ShellSegment }> =
    [];
  const endWord = () => {
    if (inWord) current.words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (current.words.length > 0) segments.push(current);
    current = { words: [], heredocs: [] };
  };
  /** Text of the `$( )` or backtick substitution opening at `at`, and where it ends. */
  const substitution = (at: number): { inner: string; end: number } => {
    if (script[at] === '`') {
      const close = script.indexOf('`', at + 1);
      const end = close === -1 ? script.length : close;
      return { inner: script.slice(at + 1, end), end: end + 1 };
    }
    let depth = 0;
    let j = at + 1;
    for (; j < script.length; j++) {
      if (script[j] === '(') depth += 1;
      else if (script[j] === ')' && --depth === 0) break;
    }
    return { inner: script.slice(at + 2, j), end: j + 1 };
  };
  let i = 0;
  while (i < script.length) {
    const c = script[i];
    if (c === "'") {
      const close = script.indexOf("'", i + 1);
      const end = close === -1 ? script.length : close;
      word += script.slice(i + 1, end);
      inWord = true;
      i = end + 1;
    } else if (c === '"') {
      inWord = true;
      i += 1;
      while (i < script.length && script[i] !== '"') {
        if (script[i] === '\\') {
          word += script[i + 1] ?? '';
          i += 2;
        } else if (script[i] === '`' || script.startsWith('$(', i)) {
          const sub = substitution(i);
          segments.push(...parseShell(sub.inner));
          i = sub.end;
        } else {
          word += script[i];
          i += 1;
        }
      }
      i += 1;
    } else if (c === '`' || script.startsWith('$(', i)) {
      const sub = substitution(i);
      segments.push(...parseShell(sub.inner));
      inWord = true;
      i = sub.end;
    } else if (c === '\\') {
      word += script[i + 1] ?? '';
      inWord = true;
      i += 2;
    } else if (c === '#' && !inWord) {
      const eol = script.indexOf('\n', i);
      i = eol === -1 ? script.length : eol;
    } else if (c === '\n') {
      endSegment();
      i += 1;
      for (const { tag, dash, segment } of pending.splice(0)) {
        const lines: string[] = [];
        while (i < script.length) {
          const eol = script.indexOf('\n', i);
          const line = script.slice(i, eol === -1 ? script.length : eol);
          i = eol === -1 ? script.length : eol + 1;
          if ((dash ? line.trim() : line) === tag) break;
          lines.push(line);
        }
        segment.heredocs.push(lines.join('\n'));
      }
    } else if (/\s/.test(c)) {
      endWord();
      i += 1;
    } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      endSegment();
      i += 1;
    } else if (script.startsWith('<<', i) && script[i + 2] !== '<') {
      const match = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|([^\s;&|()<>]+))/.exec(
        script.slice(i)
      );
      if (match) {
        pending.push({
          tag: match[2] ?? match[3] ?? match[4],
          dash: match[1] === '-',
          segment: current,
        });
        i += match[0].length;
      } else i += 2;
    } else {
      word += c;
      inWord = true;
      i += 1;
    }
  }
  endSegment();
  return segments;
}

const WRAPPERS = new Set([
  'sudo',
  'env',
  'time',
  'command',
  'exec',
  'nohup',
  'nice',
  'timeout',
  'xargs',
  'builtin',
]);
const DOWNLOADERS = new Set(['curl', 'wget']);
const REMOTE_SHELLS = new Set([
  'nc',
  'ncat',
  'netcat',
  'telnet',
  'ftp',
  'sftp',
  'scp',
  'ssh',
  'rsync',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const INTERPRETERS =
  /^(?:node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php)$/;
const PACKAGE_MANAGERS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'pip',
  'pip3',
  'uv',
  'cargo',
  'go',
  'gem',
]);
const GIT_REMOTE = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote']);
/** Calls that open a connection when run as code, in Node, Deno, Bun, Python, Ruby or PHP. */
const NETWORK_CODE_RE =
  /\b(?:fetch\s*\(|axios|XMLHttpRequest|WebSocket|https?\.(?:get|request)|net\.connect|requests\.\w+|httpx\.|urllib|urlopen|aiohttp|http\.client|Net::HTTP|open-uri|file_get_contents|curl_init)/;

function urlHosts(text: string): string[] {
  return [...text.matchAll(URL_RE)]
    .map((match) => match[1].toLowerCase())
    .filter((host) => !isLocal(host));
}

function bareHost(word: string): string | undefined {
  const host = word.replace(/^[^@/]*@/, '').split(/[/:]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) && !isLocal(host)
    ? host.toLowerCase()
    : undefined;
}

function segmentHosts(segment: ShellSegment, depth: number): string[] {
  const words = [...segment.words];
  while (words.length > 0) {
    if (/^\w+=/.test(words[0]) || /^(?:-.*|\d+[smhd]?)$/.test(words[0]))
      words.shift();
    else if (WRAPPERS.has(words[0].replace(/^.*\//, ''))) words.shift();
    else break;
  }
  if (words.length === 0) return [];
  const command = words[0].replace(/^.*\//, '');
  const args = words.slice(1);
  const positional = args.filter((arg) => !arg.startsWith('-'));
  const hosts: string[] = [];
  if (DOWNLOADERS.has(command)) {
    for (const arg of positional) {
      hosts.push(...urlHosts(arg));
      if (!arg.includes('://')) {
        const host = bareHost(arg);
        if (host) hosts.push(host);
      }
    }
  } else if (REMOTE_SHELLS.has(command)) {
    const host = positional[0] && bareHost(positional[0]);
    if (host) hosts.push(host);
    for (const arg of positional) hosts.push(...urlHosts(arg));
  } else if (command === 'git' && GIT_REMOTE.has(positional[0] ?? '')) {
    for (const arg of positional.slice(1)) {
      hosts.push(...urlHosts(arg));
      const scp = /^[^@/\s]+@([^:/\s]+):/.exec(arg)?.[1];
      if (scp && !isLocal(scp)) hosts.push(scp.toLowerCase());
    }
  } else if (PACKAGE_MANAGERS.has(command)) {
    for (const arg of positional) hosts.push(...urlHosts(arg));
  } else if (SHELLS.has(command) || command === 'eval') {
    const scripts = command === 'eval' ? [args.join(' ')] : [];
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    if (flag !== -1 && args[flag + 1] !== undefined)
      scripts.push(args[flag + 1]);
    scripts.push(...segment.heredocs);
    if (depth < 4) {
      for (const script of scripts)
        hosts.push(...scriptHosts(script, depth + 1));
    }
  } else if (INTERPRETERS.test(command)) {
    const code = [...args, ...segment.heredocs].join('\n');
    if (NETWORK_CODE_RE.test(code)) hosts.push(...urlHosts(code));
  }
  return hosts;
}

function scriptHosts(script: string, depth: number): string[] {
  return parseShell(script).flatMap((segment) => segmentHosts(segment, depth));
}

/**
 * Non-local hosts a shell command reaches over the network: through curl,
 * wget, nc, ssh and the like, a git remote, a package manager given a URL, or
 * code run by an interpreter that opens a connection. A URL that is only
 * written (an echo, or a heredoc into a file) is not a fetch.
 */
export function fetchedRemoteHosts(command: string): string[] {
  return [...new Set(scriptHosts(command, 0))];
}

/** Fails when the agent reached the web: a web search/fetch tool call, or a shell fetch of a non-local URL. */
export function webAccessCheck(
  toolCalls: readonly ToolCallRecord[]
): CheckResult {
  const hits: string[] = [];
  for (const call of toolCalls) {
    if (call.name === 'web_search' || call.name === 'web_fetch') {
      hits.push(`${call.name}${call.url ? ` ${call.url}` : ''}`);
    } else if (call.command) {
      for (const host of fetchedRemoteHosts(call.command)) {
        hits.push(`shell fetch of ${host}`);
      }
    }
  }
  return {
    name: 'controlled tools: no web access',
    passed: hits.length === 0,
    ...(hits.length > 0 ? { notes: hits.join('; ') } : {}),
  };
}

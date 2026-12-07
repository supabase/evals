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
const FETCH_WORD_RE = /(?:^|[\s;&|(`$])(?:curl|wget)\s+([^|;&]*)/g;

function isLocal(host: string): boolean {
  return LOCAL_HOSTS.has(host.toLowerCase());
}

/** Non-local hosts a shell command fetches: any http(s) URL, or a bare host given to curl/wget. */
export function fetchedRemoteHosts(command: string): string[] {
  const hosts = new Set<string>();
  for (const match of command.matchAll(URL_RE)) {
    if (!isLocal(match[1])) hosts.add(match[1].toLowerCase());
  }
  for (const match of command.matchAll(FETCH_WORD_RE)) {
    for (const word of match[1].split(/\s+/)) {
      const bare = word.replace(/^['"]|['"]$/g, '');
      if (bare.startsWith('-') || bare.includes('://')) continue;
      const host = bare.split(/[/:]/)[0];
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) && !isLocal(host)) {
        hosts.add(host.toLowerCase());
      }
    }
  }
  return [...hosts];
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

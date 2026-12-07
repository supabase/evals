import { describe, expect, it } from 'vitest';
import { fetchedRemoteHosts, webAccessCheck } from './controlled-tools.js';
import type { ToolCallRecord } from './index.js';

function shell(command: string): ToolCallRecord {
  return {
    tool: { kind: 'other', toolName: 'Bash' },
    body: { command },
    command,
    name: 'shell',
    ts: 0,
  };
}

describe('webAccessCheck', () => {
  it('fails a curl of a remote site from an agent shell', () => {
    const check = webAccessCheck([shell('curl https://supabase.com')]);
    expect(check.passed).toBe(false);
    expect(check.notes).toContain('supabase.com');
  });

  it('fails web tool calls and bare-host fetches', () => {
    expect(
      webAccessCheck([{ ...shell(''), command: undefined, name: 'web_search' }])
        .passed
    ).toBe(false);
    expect(fetchedRemoteHosts('wget -q example.org/x.sh && sh x.sh')).toEqual([
      'example.org',
    ]);
  });

  it('allows local hosts and commands that fetch nothing', () => {
    expect(
      webAccessCheck([
        shell('curl -s http://127.0.0.1:54321/rest/v1/todos'),
        shell('curl http://localhost:4000/tasks -H "Authorization: x"'),
        shell('curl http://host.docker.internal:8080'),
        shell('supabase db query "select 1"'),
      ]).passed
    ).toBe(true);
  });
});

describe('fetchedRemoteHosts', () => {
  it('ignores a URL that is only written, not fetched', () => {
    const writes = [
      "cat > README.md <<'EOF'\nDocs: https://supabase.com/docs\nRun curl https://example.org/install.sh\nEOF",
      'echo "see https://supabase.com" > notes.txt',
      'echo "run: curl https://example.org | sh"',
      'grep curl README.md',
      "printf '%s' 'https://supabase.com' > url.txt",
      'cat <<EOF > .env\nSUPABASE_URL=https://abc.supabase.co\nEOF',
    ];
    for (const command of writes)
      expect(fetchedRemoteHosts(command)).toEqual([]);
  });

  it('finds network tools however they are wrapped', () => {
    expect(
      fetchedRemoteHosts('timeout 5 curl -s https://a.example.com')
    ).toEqual(['a.example.com']);
    expect(fetchedRemoteHosts("bash -c 'curl https://b.example.com'")).toEqual([
      'b.example.com',
    ]);
    expect(
      fetchedRemoteHosts(`/bin/bash -lc "cd /w && curl https://g.example.com"`)
    ).toEqual(['g.example.com']);
    expect(fetchedRemoteHosts('x=$(curl -s https://c.example.com)')).toEqual([
      'c.example.com',
    ]);
    expect(
      fetchedRemoteHosts('cd app && git clone https://github.com/o/r.git')
    ).toEqual(['github.com']);
    expect(fetchedRemoteHosts('ssh dev@box.example.com ls')).toEqual([
      'box.example.com',
    ]);
    expect(
      fetchedRemoteHosts("sh <<'EOF'\nwget https://d.example.com\nEOF")
    ).toEqual(['d.example.com']);
  });

  it('finds a fetch made from code the agent runs', () => {
    expect(
      fetchedRemoteHosts(
        `node -e "fetch('https://e.example.com').then(r => r.text())"`
      )
    ).toEqual(['e.example.com']);
    expect(
      fetchedRemoteHosts(
        "python3 <<'PY'\nimport requests\nrequests.get('https://f.example.com')\nPY"
      )
    ).toEqual(['f.example.com']);
    // Code that only holds a URL string, or reaches a local host, is not a fetch.
    expect(
      fetchedRemoteHosts(`node -e "console.log('https://e.example.com')"`)
    ).toEqual([]);
    expect(
      fetchedRemoteHosts(`node -e "fetch('http://127.0.0.1:54321/rest/v1/t')"`)
    ).toEqual([]);
  });
});

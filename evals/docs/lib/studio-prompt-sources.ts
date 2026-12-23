// Where the bodies of the build-docs-06x-studio-prompt-* PROMPT.md files come
// from: the prompt builders in supabase/supabase, called the way the Studio
// project home page calls them. scripts/sync-studio-prompts.ts writes the
// bodies, and the scorer in studio-prompt.ts checks them against master.
// Read build-docs-060-studio-prompt-platform/README.md.
//
// The builders are dependency-free TypeScript. loadBuilders fetches them into
// a temporary folder and imports them, so it runs the code at that commit.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The supabase/supabase commit the bodies were built from. `--ref` updates it. */
export const STUDIO_PROMPT_REF = '55ac1b2081af688228e4e1c784fb87726e2de5ff';

export const REPO = 'supabase/supabase';
const BUILDER_FILES = [
  'packages/common/agent-setup-prompt.ts',
  'packages/common/agent-setup-prompt-self-hosted.ts',
];
const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;

const PROJECT_REF = 'xkqvbnzwepfjtrdmhacl';

// What apps/studio/components/interfaces/ProjectHome/useAgentPrompt.ts passes
// to each builder, with fixture values in place of a real project's details.
// When Studio changes how it calls the builders, change these to match.
const PLATFORM_PROJECT = {
  name: 'acme-todos',
  ref: PROJECT_REF,
  apiUrl: `https://${PROJECT_REF}.supabase.co`,
  publishableKey: 'sb_publishable_q3VhZ2xvY2tzLWFyZS1ub3QtcmVhbA_8sPdKx2',
  jwksUrl: `https://${PROJECT_REF}.supabase.co/auth/v1/.well-known/jwks.json`,
  mcpUrl: `https://mcp.supabase.com/mcp?project_ref=${PROJECT_REF}`,
  connectionStrings: {
    direct: `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.${PROJECT_REF}.supabase.co:5432/postgres`,
    sessionPooler: `postgresql://postgres.${PROJECT_REF}:[YOUR-DATABASE-PASSWORD]@aws-1-us-east-1.pooler.supabase.com:5432/postgres`,
    transactionPooler: `postgresql://postgres.${PROJECT_REF}:[YOUR-DATABASE-PASSWORD]@aws-1-us-east-1.pooler.supabase.com:6543/postgres`,
    dedicatedPooler: `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.${PROJECT_REF}.supabase.co:6543/postgres`,
  },
  hasIpv4Addon: false,
  secretKeyUrl: `https://supabase.com/dashboard/project/${PROJECT_REF}/settings/api-keys`,
  databasePasswordUrl: `https://supabase.com/dashboard/project/${PROJECT_REF}/database/settings`,
};

// Studio inside `supabase start`. The URL and key are the CLI's default local
// values, so they match the stack the harness starts. Studio reports the
// database on 5432, the port inside the container.
const CLI_PROJECT = {
  name: 'Default Project',
  ref: 'default',
  apiUrl: 'http://127.0.0.1:54321',
  publishableKey: 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH',
  jwksUrl: 'http://127.0.0.1:54321/auth/v1/.well-known/jwks.json',
  mcpUrl: 'http://127.0.0.1:54321/mcp',
  connectionStrings: {
    direct:
      'postgresql://postgres:[YOUR-DATABASE-PASSWORD]@127.0.0.1:5432/postgres',
  },
};

// Studio in the self-hosted Docker setup, behind Kong on port 8000
const SELF_HOSTED_PROJECT = {
  apiUrl: 'http://localhost:8000',
  publishableKey: 'sb_publishable_c2VsZi1ob3N0ZWQtZml4dHVyZQ_Lm4Rt9Qa',
  jwksUrl: 'http://localhost:8000/auth/v1/.well-known/jwks.json',
  mcpUrl: 'http://localhost:8000/mcp',
  connectionStrings: {
    direct:
      'postgresql://postgres:[YOUR-DATABASE-PASSWORD]@localhost:5432/postgres',
    sessionPooler:
      'postgresql://postgres.[POOLER_TENANT_ID]:[YOUR-DATABASE-PASSWORD]@localhost:5432/postgres',
    transactionPooler:
      'postgresql://postgres.[POOLER_TENANT_ID]:[YOUR-DATABASE-PASSWORD]@localhost:6543/postgres',
  },
};

export type Builders = {
  buildAgentSetupPrompt: (options: object) => string;
  buildSelfHostedAgentSetupPrompt: (options: object) => string;
};

/** Each eval, and how Studio builds its prompt. */
export const EVALS: { id: string; build: (b: Builders) => string }[] = [
  {
    id: 'build-docs-060-studio-prompt-platform',
    build: (b) =>
      b.buildAgentSetupPrompt({ project: PLATFORM_PROJECT, isPlatform: true }),
  },
  {
    id: 'build-docs-061-studio-prompt-cli',
    build: (b) =>
      b.buildAgentSetupPrompt({ project: CLI_PROJECT, isPlatform: false }),
  },
  {
    id: 'build-docs-062-studio-prompt-self-hosted',
    build: (b) =>
      b.buildSelfHostedAgentSetupPrompt({ project: SELF_HOSTED_PROJECT }),
  },
  {
    // the same prompt as build-docs-061; only the workspace differs
    id: 'build-docs-063-studio-prompt-cli-remote-tables',
    build: (b) =>
      b.buildAgentSetupPrompt({ project: CLI_PROJECT, isPlatform: false }),
  },
];

export async function resolveCommit(ref: string): Promise<string> {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  const response = await fetch(
    `https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(ref)}`,
    { headers: { Accept: 'application/vnd.github.sha' } }
  );
  if (!response.ok) {
    throw new Error(`could not resolve ${ref}: HTTP ${response.status}`);
  }
  return (await response.text()).trim();
}

export async function loadBuilders(commit: string): Promise<Builders> {
  // One folder for both files, so their relative imports resolve
  const dir = mkdtempSync(join(tmpdir(), 'studio-prompts-'));
  try {
    const modules = [];
    for (const path of BUILDER_FILES) {
      const url = `https://raw.githubusercontent.com/${REPO}/${commit}/${path}`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
      }
      writeFileSync(join(dir, basename(path)), await response.text());
    }
    for (const path of BUILDER_FILES) {
      modules.push(await import(pathToFileURL(join(dir, basename(path))).href));
    }
    return Object.assign({}, ...modules);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Keeps the frontmatter and replaces the body. */
export function withBody(promptMd: string, body: string): string {
  const frontmatter = promptMd.match(FRONTMATTER)?.[0];
  if (!frontmatter) throw new Error('PROMPT.md has no frontmatter');
  return `${frontmatter}\n${body.trimEnd()}\n`;
}

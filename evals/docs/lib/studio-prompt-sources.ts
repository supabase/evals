// Where the bodies of the build-docs-06x-studio-prompt-* PROMPT.md files come
// from. `pnpm sync:studio-prompts` fetches the prompt builders from
// supabase/supabase at STUDIO_PROMPT_REF, calls them with the fixtures below,
// and writes each body. Read build-docs-060-studio-prompt-platform/README.md.

/** The supabase/supabase commit the bodies were built from. The sync script updates it. */
export const STUDIO_PROMPT_REF = '55ac1b2081af688228e4e1c784fb87726e2de5ff';

export const STUDIO_PROMPT_REPO = 'supabase/supabase';

/** The builder files, fetched into one folder so their relative imports resolve. */
export const STUDIO_PROMPT_FILES = [
  'packages/common/agent-setup-prompt.ts',
  'packages/common/agent-setup-prompt-self-hosted.ts',
] as const;

const REF = 'xkqvbnzwepfjtrdmhacl';

// What apps/studio/components/interfaces/ProjectHome/useAgentPrompt.ts passes
// to each builder, with fixture values in place of a real project's details.
const PLATFORM_PROJECT = {
  name: 'acme-todos',
  ref: REF,
  apiUrl: `https://${REF}.supabase.co`,
  publishableKey: 'sb_publishable_q3VhZ2xvY2tzLWFyZS1ub3QtcmVhbA_8sPdKx2',
  jwksUrl: `https://${REF}.supabase.co/auth/v1/.well-known/jwks.json`,
  mcpUrl: `https://mcp.supabase.com/mcp?project_ref=${REF}`,
  connectionStrings: {
    direct: `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.${REF}.supabase.co:5432/postgres`,
    sessionPooler: `postgresql://postgres.${REF}:[YOUR-DATABASE-PASSWORD]@aws-1-us-east-1.pooler.supabase.com:5432/postgres`,
    transactionPooler: `postgresql://postgres.${REF}:[YOUR-DATABASE-PASSWORD]@aws-1-us-east-1.pooler.supabase.com:6543/postgres`,
    dedicatedPooler: `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.${REF}.supabase.co:6543/postgres`,
  },
  hasIpv4Addon: false,
  secretKeyUrl: `https://supabase.com/dashboard/project/${REF}/settings/api-keys`,
  databasePasswordUrl: `https://supabase.com/dashboard/project/${REF}/database/settings`,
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

export type StudioPromptBuilders = {
  buildAgentSetupPrompt: (options: Record<string, unknown>) => string;
  buildSelfHostedAgentSetupPrompt: (options: Record<string, unknown>) => string;
};

/** Each eval, and how Studio builds its prompt. */
export const STUDIO_PROMPT_EVALS: {
  id: string;
  build: (builders: StudioPromptBuilders) => string;
}[] = [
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

import { parseEnv } from 'node:util';
import type { LocalStackEvalContext } from '@supabase-evals/core';

export const PROJECT_DIR = 'supabase-project';

const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.override.yml'];

export type Env = Record<string, string | undefined>;

export interface ProjectFiles {
  env: Env | null;
  envNote: string;
  composeFiles: { path: string; text: string }[];
}

export async function readProject(
  ctx: LocalStackEvalContext
): Promise<ProjectFiles> {
  const envPath = `${PROJECT_DIR}/.env`;
  let env: Env | null = null;
  let envNote = '';
  if (await ctx.fileExists(envPath)) {
    env = parseEnv(await ctx.readFile(envPath));
  } else {
    envNote = `${envPath} does not exist`;
  }

  const composeFiles: { path: string; text: string }[] = [];
  for (const name of COMPOSE_FILES) {
    const path = `${PROJECT_DIR}/${name}`;
    if (await ctx.fileExists(path)) {
      composeFiles.push({ path, text: await ctx.readFile(path) });
    }
  }

  return { env, envNote, composeFiles };
}

export function envValue(env: Env, key: string): string {
  return (env[key] ?? '').trim();
}

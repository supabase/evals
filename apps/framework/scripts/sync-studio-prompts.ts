// Builds the bodies of the build-docs-06x-studio-prompt-* PROMPT.md files from
// the prompt builders in supabase/supabase, so the evals send the exact prompt
// that the Studio project home page hands out.
//
//   pnpm sync:studio-prompts                  rebuild at the pinned commit
//   pnpm sync:studio-prompts --ref master     rebuild at a branch, tag or commit, and pin it
//   pnpm sync:studio-prompts --check          fail if a body differs from the pinned commit
//
// The builders are dependency-free TypeScript. The script fetches them into a
// temporary folder and imports them, so it runs the code at that commit.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  STUDIO_PROMPT_EVALS,
  STUDIO_PROMPT_FILES,
  STUDIO_PROMPT_REF,
  STUDIO_PROMPT_REPO,
  type StudioPromptBuilders,
} from '../../../evals/docs/lib/studio-prompt-sources.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const DOCS_DIR = join(ROOT, 'evals/docs');
const SOURCES_PATH = join(DOCS_DIR, 'lib/studio-prompt-sources.ts');
const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;

async function resolveCommit(ref: string): Promise<string> {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  const response = await fetch(
    `https://api.github.com/repos/${STUDIO_PROMPT_REPO}/commits/${encodeURIComponent(ref)}`,
    { headers: { Accept: 'application/vnd.github.sha' } }
  );
  if (!response.ok) {
    throw new Error(`could not resolve ${ref}: HTTP ${response.status}`);
  }
  return (await response.text()).trim();
}

async function loadBuilders(commit: string): Promise<StudioPromptBuilders> {
  const dir = mkdtempSync(join(tmpdir(), 'studio-prompts-'));
  try {
    for (const path of STUDIO_PROMPT_FILES) {
      const url = `https://raw.githubusercontent.com/${STUDIO_PROMPT_REPO}/${commit}/${path}`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
      }
      writeFileSync(join(dir, basename(path)), await response.text());
    }
    const [platform, selfHosted] = await Promise.all(
      STUDIO_PROMPT_FILES.map(
        (path) => import(pathToFileURL(join(dir, basename(path))).href)
      )
    );
    return {
      buildAgentSetupPrompt: platform.buildAgentSetupPrompt,
      buildSelfHostedAgentSetupPrompt:
        selfHosted.buildSelfHostedAgentSetupPrompt,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Keeps the frontmatter and replaces the body. */
function withBody(promptMd: string, body: string): string {
  const frontmatter = promptMd.match(FRONTMATTER)?.[0];
  if (!frontmatter) throw new Error('PROMPT.md has no frontmatter');
  return `${frontmatter}\n${body.trimEnd()}\n`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      ref: { type: 'string' },
      check: { type: 'boolean', default: false },
    },
  });
  if (values.check && values.ref) {
    throw new Error('--check compares with the pinned commit; leave out --ref');
  }

  const commit = await resolveCommit(values.ref ?? STUDIO_PROMPT_REF);
  const builders = await loadBuilders(commit);
  const stale: string[] = [];

  for (const { id, build } of STUDIO_PROMPT_EVALS) {
    const path = join(DOCS_DIR, id, 'PROMPT.md');
    const current = readFileSync(path, 'utf8');
    const expected = withBody(current, build(builders));
    if (current === expected) continue;
    stale.push(id);
    if (!values.check) writeFileSync(path, expected);
  }

  if (values.check) {
    if (stale.length > 0) {
      console.error(
        `These PROMPT.md bodies differ from what ${STUDIO_PROMPT_REPO}@${commit} builds:\n` +
          stale.map((id) => `  evals/docs/${id}/PROMPT.md`).join('\n') +
          "\nDon't edit them by hand. Run `pnpm sync:studio-prompts`, or `pnpm sync:studio-prompts --ref <ref>` to move to another commit."
      );
      process.exit(1);
    }
    console.log(
      `All Studio prompt bodies match ${STUDIO_PROMPT_REPO}@${commit}.`
    );
    return;
  }

  if (commit !== STUDIO_PROMPT_REF) {
    const sources = readFileSync(SOURCES_PATH, 'utf8');
    writeFileSync(
      SOURCES_PATH,
      sources.replace(
        /export const STUDIO_PROMPT_REF = '[0-9a-f]{40}';/,
        `export const STUDIO_PROMPT_REF = '${commit}';`
      )
    );
    console.log(`Pinned ${STUDIO_PROMPT_REPO}@${commit}.`);
  }
  console.log(
    stale.length > 0
      ? `Updated ${stale.join(', ')}.`
      : 'Every body was already up to date.'
  );
}

await main();

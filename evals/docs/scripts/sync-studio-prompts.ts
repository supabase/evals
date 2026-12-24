// Writes the bodies of the build-docs-06x-studio-prompt-* PROMPT.md files from
// the prompt builders in supabase/supabase, so the evals send the exact prompt
// that the Studio project home page hands out. Run it from the repo root:
//
//   pnpm -C apps/framework exec tsx ../../evals/docs/scripts/sync-studio-prompts.ts [options]
//
//   (no options)     rebuild at the pinned commit
//   --ref master          rebuild at a branch, tag or commit, and pin it
//   --check               fail if a body differs from the pinned commit
//   --check --ref master  fail if a body differs from Studio on master, and
//                         change nothing. Run it to see if Studio changed a
//                         prompt since the pin.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  EVALS,
  loadBuilders,
  REPO,
  resolveCommit,
  STUDIO_PROMPT_REF,
  withBody,
} from '../lib/studio-prompt-sources.js';

const DOCS_DIR = resolve(fileURLToPath(import.meta.url), '../..');
const SOURCES_PATH = join(DOCS_DIR, 'lib/studio-prompt-sources.ts');

async function main() {
  const { values } = parseArgs({
    options: {
      ref: { type: 'string' },
      check: { type: 'boolean', default: false },
    },
  });
  const commit = await resolveCommit(values.ref ?? STUDIO_PROMPT_REF);
  const builders = await loadBuilders(commit);
  const stale: string[] = [];

  for (const { id, build } of EVALS) {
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
        `These PROMPT.md bodies differ from what ${REPO}@${commit} builds:\n` +
          stale.map((id) => `  evals/docs/${id}/PROMPT.md`).join('\n') +
          "\nDon't edit them by hand. Run evals/docs/scripts/sync-studio-prompts.ts, with --ref <ref> to move to another commit."
      );
      process.exit(1);
    }
    console.log(`All Studio prompt bodies match ${REPO}@${commit}.`);
    return;
  }

  if (commit !== STUDIO_PROMPT_REF) {
    writeFileSync(
      SOURCES_PATH,
      readFileSync(SOURCES_PATH, 'utf8').replace(
        /export const STUDIO_PROMPT_REF = '[0-9a-f]{40}';/,
        `export const STUDIO_PROMPT_REF = '${commit}';`
      )
    );
    console.log(`Pinned ${REPO}@${commit}.`);
  }
  console.log(
    stale.length > 0
      ? `Updated ${stale.join(', ')}.`
      : 'Every body was already up to date.'
  );
}

await main();

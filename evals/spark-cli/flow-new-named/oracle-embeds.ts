import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const libDir = join(dirname(fileURLToPath(import.meta.url)), '../lib');

/** A file in `lib/`, read on the host. Test helper. */
export const readLib = (path: string) =>
  readFileSync(join(libDir, path), 'utf8');

/** The contents of the heredoc `cat > <path> <<'TAG'` in an ORACLE.sh. Test helper. */
export function heredoc(script: string, path: string): string | undefined {
  const match = new RegExp(
    `cat > ${path.replaceAll('.', '\\.')} <<'(\\w+)'\\n([\\s\\S]*?)\\n\\1\\n`
  ).exec(script);
  return match ? `${match[2]}\n` : undefined;
}

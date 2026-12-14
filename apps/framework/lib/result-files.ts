import { existsSync } from 'node:fs';
import { glob, readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEvalMarkdown } from '@supabase-evals/core/eval-markdown';
import {
  evalSuiteSchema,
  rawEvalResultSchema,
  type EvalSuite,
} from '@supabase-evals/core/eval-metadata';
import {
  getExperimentDisplayMetadata,
  type ExperimentConfig,
  type ExperimentDisplayMetadata,
} from '@supabase-evals/core';
import { validateCustomMetadata } from './custom-metadata.js';
import { discoverExperimentFiles } from './experiment-files.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(__dirname, '..', '..', '..');
const RESULTS_DIR = join(ROOT, 'results');
const EVALS_DIR = join(ROOT, 'evals');
const EXPERIMENTS_DIR = join(ROOT, 'experiments');

export interface ExperimentMetadata {
  display: ExperimentDisplayMetadata;
  skills: string[];
}

export async function loadExperimentMetadata(): Promise<
  Map<string, ExperimentMetadata>
> {
  const map = new Map<string, ExperimentMetadata>();
  for (const experiment of await discoverExperimentFiles(EXPERIMENTS_DIR)) {
    const mod = await import(pathToFileURL(experiment.path).href);
    const config: ExperimentConfig = mod.default;
    map.set(`${experiment.suite}/${experiment.name}`, {
      display: getExperimentDisplayMetadata(config),
      skills: config.skills ?? [],
    });
  }
  return map;
}

export type PromptData = Awaited<ReturnType<typeof readPrompt>>;

/** Finds an eval prompt within `evals/`. */
export async function readPrompt(evalId: string) {
  const evalsDir = resolve(EVALS_DIR);
  if (!existsSync(evalsDir)) {
    return undefined;
  }
  for (const suiteDir of await readdir(evalsDir)) {
    const promptPath = resolve(evalsDir, suiteDir, evalId, 'PROMPT.md');
    if (
      !promptPath.startsWith(`${evalsDir}${sep}`) ||
      !existsSync(promptPath)
    ) {
      continue;
    }
    const parsed = parseEvalMarkdown(
      await readFile(promptPath, 'utf8'),
      promptPath
    );
    return {
      ...parsed.metadata,
      customMetadata: await validateCustomMetadata(
        join(evalsDir, suiteDir),
        parsed.metadata.customMetadata,
        relative(ROOT, promptPath).split(sep).join('/')
      ),
      suite: evalSuiteSchema.parse(suiteDir),
      prompt: parsed.body,
      promptSourcePath: relative(ROOT, promptPath).split(sep).join('/'),
    };
  }
  return undefined;
}

export interface ResultFile {
  /** Path relative to `results/`. */
  sourcePath: string;
  absolutePath: string;
  result: ReturnType<typeof rawEvalResultSchema.parse>;
}

export interface CollectOptions {
  includeExperiment?: (experiment: string) => boolean;
  includeSuite?: (suite: EvalSuite) => boolean;
  includeEval?: (evalId: string) => boolean;
  /** Called when a result file fails schema validation. */
  onUnparseable?: (sourcePath: string, message: string) => void;
  resultsDir?: string;
}

interface ResultPath {
  sourcePath: string;
  absolutePath: string;
  suite: EvalSuite;
  experiment: string;
  evalId: string;
}

/** Finds results in `results/<suite>/<experiment>/<eval>/run-<n>/result.json`. */
export async function findResultPaths({
  includeExperiment,
  includeSuite,
  includeEval,
  resultsDir = RESULTS_DIR,
}: Omit<CollectOptions, 'onUnparseable'> = {}): Promise<ResultPath[]> {
  if (!existsSync(resultsDir)) {
    return [];
  }
  const paths: string[] = [];
  // Two patterns because `*` alone skips dot-prefixed eval directories.
  for await (const absolutePath of glob([
    join(resultsDir, '*', '*', '*', 'run-*', 'result.json'),
    join(resultsDir, '*', '*', '.*', 'run-*', 'result.json'),
  ])) {
    paths.push(absolutePath);
  }
  const results: ResultPath[] = [];
  for (const absolutePath of paths.sort()) {
    const sourcePath = relative(resultsDir, absolutePath).split(sep).join('/');
    const [suite, name, evalId, runEntry] = sourcePath.split('/');
    const parsedSuite = evalSuiteSchema.safeParse(suite);
    if (!parsedSuite.success || name.startsWith('.') || name.startsWith('_')) {
      continue;
    }
    if (includeSuite && !includeSuite(parsedSuite.data)) {
      continue;
    }
    if (!/^run-\d+$/.test(runEntry)) {
      continue;
    }
    if (includeExperiment && !includeExperiment(name)) {
      continue;
    }
    if (includeEval && !includeEval(evalId)) {
      continue;
    }
    results.push({
      sourcePath,
      absolutePath,
      suite: parsedSuite.data,
      experiment: name,
      evalId,
    });
  }
  return results;
}

export async function* readResultFiles(
  paths: ResultPath[],
  onUnparseable?: CollectOptions['onUnparseable']
): AsyncGenerator<ResultFile> {
  for (const { sourcePath, absolutePath, suite, experiment, evalId } of paths) {
    const raw: unknown = JSON.parse(await readFile(absolutePath, 'utf8'));
    const parsed = rawEvalResultSchema.safeParse(raw);
    if (!parsed.success) {
      onUnparseable?.(sourcePath, parsed.error.issues[0]?.message ?? '');
      continue;
    }
    if (
      parsed.data.experiment !== experiment ||
      parsed.data.eval !== evalId ||
      (parsed.data.suite !== undefined && parsed.data.suite !== suite)
    ) {
      throw new Error(
        `Result does not match its suite, experiment, or eval path: ${sourcePath}. Rerun the eval.`
      );
    }
    yield { sourcePath, absolutePath, result: parsed.data };
  }
}

export async function collectResultFiles({
  onUnparseable,
  ...options
}: CollectOptions = {}): Promise<ResultFile[]> {
  const files: ResultFile[] = [];
  const paths = await findResultPaths(options);
  for await (const file of readResultFiles(paths, onUnparseable)) {
    files.push(file);
  }
  return files;
}

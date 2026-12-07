import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  armIdSchema,
  evalSuiteSchema,
} from '@supabase-evals/core/eval-metadata';

const budgetSchema = z.object({
  /**
   * Planned attempts: one per arm in each block. Retries of an `infra_error`
   * do not count here (each arm gets up to `retries` of them), so set this to
   * the number of arm-in-block runs the plan holds.
   */
  maxRuns: z.number().int().min(1),
  /** No block starts unless every arm in it fits before this many minutes; arm builds count toward it. */
  maxWallMinutes: z.number().positive(),
  /** The agent turn's timeout, and the per-attempt estimate for admitting a block. */
  attemptTimeoutMinutes: z.number().positive().default(30),
  /**
   * Hard cap on a whole attempt: setup, agent turn, scoring and teardown.
   * Defaults to `attemptTimeoutMinutes` plus 30. An attempt past it is an `infra_error`.
   */
  attemptCapMinutes: z.number().positive().optional(),
  /** Retries of an `infra_error` attempt. */
  retries: z.number().int().min(0).default(1),
});

const studySchema = z.object({
  /** The control arm (no Spark), e.g. `postgres`. */
  control: armIdSchema,
  /** Scenario id → score group. Level 1 is usage-weighted, workflows equal-weighted, `separate` is reported on its own. */
  groups: z.record(z.string(), z.enum(['level1', 'workflow', 'separate'])),
  /** `screen` applies the screen's selection rules; `confirm` answers both questions. */
  stage: z.enum(['screen', 'confirm']),
});

export const matrixSpecSchema = z
  .object({
    /** Spec name; the first part of the run id and a results path segment. */
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    suite: evalSuiteSchema,
    arms: z
      .array(
        z.object({
          id: armIdSchema,
          /** One experiment file per agent, repo-relative. Every arm lists the same agents. */
          experiments: z.array(z.string().min(1)).min(1),
        })
      )
      .min(2),
    /** Eval ids under `evals/<suite>/`, or repo-relative scenario folders. */
    scenarios: z.array(z.string().min(1)).min(1),
    reps: z.number().int().min(1),
    seed: z.number().int(),
    /** Usage weight per scenario id; unlisted scenarios weigh 1. */
    weights: z.record(z.string(), z.number().positive()).default({}),
    budget: budgetSchema,
    /** Repo-relative arm-form table (`arm-form.table.json`) whose `markers` override the metric defaults. */
    markersFile: z.string().optional(),
    study: studySchema.optional(),
    /** Bootstrap resamples for confidence intervals. */
    bootstrap: z.number().int().min(100).default(2000),
  })
  .refine(
    (spec) => new Set(spec.arms.map((arm) => arm.id)).size === spec.arms.length,
    { message: 'arm ids must be unique', path: ['arms'] }
  )
  .refine(
    (spec) =>
      !spec.study || spec.arms.some((arm) => arm.id === spec.study?.control),
    { message: 'study.control must be one of the arms', path: ['study'] }
  );

export type MatrixSpec = z.infer<typeof matrixSpecSchema>;
export type MatrixBudget = MatrixSpec['budget'];

export function loadMatrixSpec(path: string): {
  spec: MatrixSpec;
  raw: string;
} {
  const raw = readFileSync(path, 'utf8');
  const parsed = matrixSpecSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(
      `invalid matrix spec ${path}: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')}`
    );
  }
  return { spec: parsed.data, raw };
}

/** Minutes a whole attempt may take before the harness gives up on it. */
export function attemptCapMinutes(budget: MatrixBudget): number {
  return budget.attemptCapMinutes ?? budget.attemptTimeoutMinutes + 30;
}

/** Minutes one block can take: every arm's attempt and its retries. */
export function blockMinutes(budget: MatrixBudget, arms: number): number {
  return arms * budget.attemptTimeoutMinutes * (1 + budget.retries);
}

/** Rejects a budget that can't admit one block in the minutes left. */
export function assertBudgetAdmitsBlock(
  budget: MatrixBudget,
  arms: number,
  minutesLeft: number
): void {
  const needed = blockMinutes(budget, arms);
  if (minutesLeft < needed) {
    throw new Error(
      `maxWallMinutes leaves ${minutesLeft.toFixed(1)} min, but one block needs ` +
        `${needed} min (${arms} arms × ${budget.attemptTimeoutMinutes} min × (1 + ${budget.retries} retries))`
    );
  }
}

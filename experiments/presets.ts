import {
  claudeCodeAgent,
  codexAgent,
  grokAgent,
  opencodeAgent,
  platformLiteRuntime,
  supabaseMcpServer,
  type ExperimentConfig,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';

type ExperimentPreset = Pick<
  ExperimentConfig,
  'agent' | 'runtime' | 'localStack' | 'skills' | 'skipEval'
>;

const skills = ['supabase', 'supabase-postgres-best-practices'];

/** The eval that needs a build with `show_query`, which only its own experiment has. */
export const SHOW_QUERY_EVAL_ID =
  'investigate-database-001-show-query-recent-orders';

export const isMcpAppsEval = (ev: {
  metadata: { customMetadata?: Record<string, unknown> };
}) => ev.metadata.customMetadata?.mcpApps === true;

function defaultRuntime() {
  return platformLiteRuntime({ mcpServers: [supabaseMcpServer()] });
}

export const claudeCodeOpus55 = {
  agent: claudeCodeAgent({
    model: 'claude-opus-5-5',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
  skipEval: isMcpAppsEval,
} satisfies ExperimentPreset;

export const claudeCodeSonnet55 = {
  agent: claudeCodeAgent({
    model: 'claude-sonnet-5-5',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
  skipEval: isMcpAppsEval,
} satisfies ExperimentPreset;

export const codexGpt6Luna = {
  agent: codexAgent({
    model: 'gpt-6-luna',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
  skipEval: isMcpAppsEval,
} satisfies ExperimentPreset;

export const codexGpt6LunaNoSkills = {
  ...codexGpt6Luna,
  skills: [],
  // Evals that override `skills: []` already run under the baseline experiment.
  skipEval: (ev) => ev.metadata.skills?.length === 0 || isMcpAppsEval(ev),
} satisfies ExperimentPreset;

export const codexGpt61Sol = {
  agent: codexAgent({
    model: 'gpt-6.1-sol',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
  skipEval: isMcpAppsEval,
} satisfies ExperimentPreset;

export const grok47 = {
  agent: grokAgent({
    model: 'grok-4.7',
    reasoningEffort: 'high',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
  skipEval: isMcpAppsEval,
} satisfies ExperimentPreset;

export const opencodeKimiK3 = {
  agent: opencodeAgent({
    model: 'moonshotai/kimi-k3',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
  skipEval: isMcpAppsEval,
} satisfies ExperimentPreset;

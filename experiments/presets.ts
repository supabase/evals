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
} satisfies ExperimentPreset;

export const claudeCodeSonnet55 = {
  agent: claudeCodeAgent({
    model: 'claude-sonnet-5-5',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

export const codexGpt6Luna = {
  agent: codexAgent({
    model: 'gpt-6-luna',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

export const codexGpt6LunaNoSkills = {
  ...codexGpt6Luna,
  skills: [],
  // Evals that override `skills: []` already run under the baseline experiment.
  skipEval: (ev) => ev.metadata.skills?.length === 0,
} satisfies ExperimentPreset;

export const codexGpt61Sol = {
  agent: codexAgent({
    model: 'gpt-6.1-sol',
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

export const grok47 = {
  agent: grokAgent({
    model: 'grok-4.7',
    reasoningEffort: 'high',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

export const opencodeKimiK3 = {
  agent: opencodeAgent({
    model: 'moonshotai/kimi-k3',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

export const opencodeQwen4 = {
  agent: opencodeAgent({
    model: 'alibaba/qwen4-35b-a3b',
    // Newer than the pinned opencode CLI's bundled model catalog.
    declareModel: true,
    reasoningEffort: 'medium',
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

// Diagnostic: Qwen with less reasoning per turn, to see how much of its
// per-turn latency is thinking tokens.
export const opencodeQwen4Low = {
  ...opencodeQwen4,
  agent: opencodeAgent({
    model: 'alibaba/qwen4-35b-a3b',
    declareModel: true,
    reasoningEffort: 'low',
  }),
} satisfies ExperimentPreset;

// Diagnostic: a fast closed model through OpenCode, to separate harness
// overhead from model and provider speed.
export const opencodeSonnet55 = {
  agent: opencodeAgent({
    model: 'anthropic/claude-sonnet-5.5',
    declareModel: true,
  }),
  runtime: defaultRuntime(),
  localStack: localStackRuntime(),
  skills,
} satisfies ExperimentPreset;

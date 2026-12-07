import {
  defineExperiment,
  oracleAgent,
  platformLiteRuntime,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';

export default defineExperiment({
  agent: oracleAgent(),
  // Tools-mode runtime only; matrix scenarios run on the local stack.
  runtime: platformLiteRuntime({ mcpServers: [] }),
  localStack: localStackRuntime({ armId: 'a2' }),
  skills: [],
});

import type { CommandResult } from '@supabase-evals/core';

/** What a lifecycle factory gets: the arm, and ways to call its CLI as the harness. */
export interface LifecycleContext {
  /** The runtime's arm id; undefined for a runtime without one. */
  armId?: string;
  /** Runs `supabase <argv>` in the workspace as a harness call. `stdin` is piped in. */
  run(
    argv: readonly string[],
    options?: { stdin?: string; timeoutMs?: number }
  ): Promise<CommandResult>;
  /** Runs a shell command in the workspace as the sandbox user, as a harness call. */
  exec(
    command: string,
    options?: { timeoutMs?: number }
  ): Promise<CommandResult>;
  /** The agent's `$HOME` in the sandbox. */
  home: string;
  /** Absolute workspace path in the sandbox. */
  workspace: string;
  /** Services the eval asked for; undefined means the full stack. */
  includeServices?: readonly string[];
}

/**
 * Every harness-side CLI call on the local stack goes through one of these.
 * The default lifecycle makes exactly the calls the harness made before hooks
 * existed.
 */
export interface LocalStackLifecycle {
  /** Edits workspace files after `local/` is copied in, before `cleanup`. */
  prepare(): Promise<void>;
  /** Stops a stack a dead run left behind. Idempotent, and never deletes the workspace. */
  cleanup(): Promise<void>;
  /** Starts the stack before the agent turn. */
  start(): Promise<void>;
  /** Applies the scenario's `SEED.sql` to the running stack. */
  seed(sql: string): Promise<void>;
  /** The stack's `status -o json` call. Exit 0 means running. */
  status(): Promise<CommandResult>;
  /** Stops the stack, keeping its data, when the agent should start it. */
  stop(): Promise<void>;
  /** Repairs what the agent tore down, before scoring. */
  ensureReady(): Promise<void>;
  /** Stops the stack and deletes its data after scoring. */
  teardown(): Promise<void>;
}

/** Per-arm hooks; any hook left out keeps the default. */
export type LifecycleFactory = (
  ctx: LifecycleContext
) => Partial<LocalStackLifecycle>;

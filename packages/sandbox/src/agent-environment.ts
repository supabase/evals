/**
 * The agent's execution environment — composed from toggleable pieces.
 *
 * Both eval modes give a CLI agent the *same* sandbox: the Supabase image (node,
 * git, the Supabase CLI, the skills CLI), the agent's full tooling, and any
 * requested skills installed for it to read. The ONE thing that differs is the
 * Supabase local stack:
 *
 *   - `localStack` set    → local-stack mode: host networking + `supabase start`.
 *   - `localStack` omitted → tools mode: no stack; the eval's tools come from MCP.
 *
 * `localStackRuntime` and `createBareSandbox` are both just configurations of
 * this builder, so adding/removing an environment component happens in one place.
 */

import type { SandboxMount, SkillSource } from '@supabase-evals/core';
import { DockerSandbox } from './docker-sandbox.js';
import type { LifecycleFactory, LocalStackLifecycle } from './lifecycle.js';
import {
  createLifecycleContext,
  ensureAgentSandboxImage,
  ensureSupabaseSandboxImage,
  resolveLifecycle,
  setupSupabaseSandbox,
  teardownSupabaseProject,
} from './supabase.js';
import { installSkills, type SkillEntry } from './skills.js';

/** Supabase-local-stack component of the environment. */
export interface LocalStackSetup {
  /** Services to start; others are excluded to keep boots fast. */
  includeServices?: readonly string[];
  /** Whether the stack is already running when the agent starts (default true). */
  projectRunning?: boolean;
  /** Link the CLI to a mocked hosted project (platform-lite) at this host port. */
  hosted?: { port: number; pgPort?: number; ref: string; accessToken: string };
  /** Skip installing the real CLI, for scenarios where the agent installs it itself. */
  skipCliInstall?: boolean;
  cliBuildPath?: string;
  /** Arm id: turns on the CLI call log and is handed to the lifecycle. */
  armId?: string;
  /** Per-arm lifecycle hooks; omitted hooks keep today's calls. */
  lifecycle?: LifecycleFactory;
  /** SQL seeded through the lifecycle before the agent turn. */
  seedSql?: string;
}

export interface AgentEnvironmentOptions {
  mountDockerSocket?: boolean;
  /** CLI release to install for local-stack sessions. */
  cliVersion?: string;
  /** Host directory whose contents seed the workspace. */
  localDir?: string;
  /** Skills to install into the sandbox (in every CLI harness's project scope). */
  skills?: readonly SkillSource[];
  /**
   * Run the Supabase local stack. Present → local-stack mode; omitted → tools
   * mode. This is the only difference between the two environments.
   */
  localStack?: LocalStackSetup;
  /**
   * Extra host directories bind-mounted into the sandbox (read-only by
   * default) — e.g. a local MCP server build the in-container agent must be
   * able to launch.
   */
  mounts?: readonly SandboxMount[];
  /** Container-level env vars set for every process in the sandbox. */
  env?: Readonly<Record<string, string>>;
  /** Agent CLI `pkg@version` specs to bake into a cached image. */
  agentClis?: readonly string[];
}

export interface AgentEnvironment {
  /** The created sandbox (the CLI agent's working directory + tools). */
  sandbox: DockerSandbox;
  /** Skills installed in the sandbox, for the discovery prompt. */
  skills: SkillEntry[];
  cliVersion?: string;
  /** The local stack's lifecycle; set in local-stack mode. */
  lifecycle?: LocalStackLifecycle;
  /** Stop the sandbox. */
  close(): Promise<void>;
}

export async function createAgentEnvironment(
  options: AgentEnvironmentOptions = {}
): Promise<AgentEnvironment> {
  // Same base image for both modes — it carries the common agent tooling (node,
  // git, the skills CLI). The Supabase CLI is NOT in it; it's installed by
  // setupSupabaseSandbox only in local-stack mode. That + starting the stack is
  // the entire mode difference.
  const image = options.agentClis?.length
    ? await ensureAgentSandboxImage(options.agentClis)
    : await ensureSupabaseSandboxImage();
  const sandbox = await DockerSandbox.create({
    image,
    mountDockerSocket: options.mountDockerSocket,
    // The local stack needs host networking so the Supabase CLI can health-check
    // the ports `supabase start` publishes on 127.0.0.1. Tools mode runs no
    // stack and instead reaches host-side platform-lite over the default bridge
    // via host.docker.internal — so bridge there.
    network: options.localStack ? 'host' : undefined,
    mounts: options.mounts,
    env: options.env,
  });
  const localStack = options.localStack;
  const lifecycle = localStack
    ? resolveLifecycle(
        sandbox,
        createLifecycleContext(
          sandbox,
          localStack.armId,
          localStack.includeServices
        ),
        localStack.lifecycle
      )
    : undefined;
  try {
    let cliVersion: string | undefined;
    if (localStack) {
      cliVersion = await setupSupabaseSandbox(sandbox, {
        cliVersion: options.cliVersion,
        cliBuildPath: localStack.cliBuildPath,
        includeServices: localStack.includeServices,
        localDir: options.localDir,
        projectRunning: localStack.projectRunning,
        hosted: localStack.hosted,
        skipCliInstall: localStack.skipCliInstall,
        lifecycle,
        callLog:
          localStack.armId === undefined
            ? undefined
            : { armId: localStack.armId },
        seedSql: localStack.seedSql,
      });
    } else if (options.localDir) {
      await sandbox.copyToContainer(options.localDir, sandbox.workdir);
    }
    // Skills are installed in both modes, into every CLI harness's native
    // project scope (see installSkills) so each agent discovers them itself.
    const skills = await installSkills(sandbox, options.skills ?? []);
    return {
      sandbox,
      skills,
      cliVersion,
      lifecycle,
      close: () => sandbox.stop(),
    };
  } catch (err) {
    // A failed setup can leave a stack running.
    if (localStack) await teardownSupabaseProject(sandbox, lifecycle);
    await sandbox.stop();
    throw err;
  }
}

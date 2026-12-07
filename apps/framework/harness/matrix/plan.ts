import { createHash } from 'node:crypto';

/** Deterministic PRNG (mulberry32) so a seed replays the same order. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** One (scenario, agent, rep): every applicable arm runs back to back. */
export type Block = {
  scenario: string;
  agent: string;
  rep: number;
  /** Arm ids in the seeded order they run in. */
  arms: string[];
};

export function blockKey(block: Pick<Block, 'scenario' | 'agent' | 'rep'>) {
  return `${block.scenario}/${block.agent}/run-${block.rep}`;
}

/**
 * Blocks in a seeded shuffle, each with its arms in a seeded order.
 * `applicable` drops arms a scenario's `arms:` (or an experiment's skip) excludes.
 */
export function planBlocks(options: {
  scenarios: readonly string[];
  agents: readonly string[];
  reps: number;
  arms: readonly string[];
  seed: number;
  applicable: (scenario: string, agent: string, armId: string) => boolean;
}): Block[] {
  const random = seededRandom(options.seed);
  const cells = options.scenarios.flatMap((scenario) =>
    options.agents.flatMap((agent) =>
      Array.from({ length: options.reps }, (_, i) => ({
        scenario,
        agent,
        rep: i + 1,
      }))
    )
  );
  return shuffle(cells, random).map((cell) => ({
    ...cell,
    arms: shuffle(
      options.arms.filter((arm) =>
        options.applicable(cell.scenario, cell.agent, arm)
      ),
      random
    ),
  }));
}

/** What a run id covers: rerunning resumes it only when every part matches. */
export type RunIdentity = {
  specName: string;
  specContent: string;
  /** Per arm: the resolved CLI (commit SHA, or release version). */
  armSources: Record<string, string>;
  /** Hash of every experiment file's content, by path. */
  experimentHashes: Record<string, string>;
};

export function computeRunId(identity: RunIdentity): string {
  const sorted = (record: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(record).sort(([a], [b]) => a.localeCompare(b))
    );
  const hash = createHash('sha256')
    .update(
      JSON.stringify({
        spec: identity.specContent,
        arms: sorted(identity.armSources),
        experiments: sorted(identity.experimentHashes),
      })
    )
    .digest('hex')
    .slice(0, 12);
  return `${identity.specName}-${hash}`;
}

export function hashContent(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

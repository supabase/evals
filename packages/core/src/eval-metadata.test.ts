import { describe, expect, it } from 'vitest';
import {
  evalFrontmatterSchema,
  evalMetadataSchema,
  rawEvalResultSchema,
} from './eval-metadata.js';

it('preserves the requested MCP revision and resolved commit in results', () => {
  const repoSources = {
    'supabase/mcp': {
      revision: 'feature/experiment',
      commitSha: 'a'.repeat(40),
    },
  };
  const parsed = rawEvalResultSchema.parse({
    experiment: 'test-experiment',
    eval: 'test-eval',
    interface: 'mcp',
    repoSources,
  });
  expect(parsed.repoSources).toEqual(repoSources);
});

describe('cliVersion schema', () => {
  const BETA_VERSION = '2.118.0-beta.60';

  it('round-trips a resolved beta version through the frontmatter metadata schema', () => {
    const parsed = evalMetadataSchema.parse({
      stage: 'build',
      product: ['database'],
      topic: ['sql'],
      interface: 'cli',
      preinstallCli: true,
      startLocalStack: false,
      cliVersion: BETA_VERSION,
    });

    expect(parsed.cliVersion).toBe(BETA_VERSION);
  });

  it('round-trips a resolved beta version through the result schema', () => {
    const parsed = rawEvalResultSchema.parse({
      experiment: 'test-experiment',
      eval: 'test-eval',
      interface: 'cli',
      cliVersion: BETA_VERSION,
    });

    expect(parsed.cliVersion).toBe(BETA_VERSION);
  });

  it('still rejects a non-version string', () => {
    expect(() =>
      evalMetadataSchema.parse({
        stage: 'build',
        product: ['database'],
        topic: ['sql'],
        interface: 'cli',
        preinstallCli: true,
        startLocalStack: false,
        cliVersion: 'stable',
      })
    ).toThrow();
  });
});

describe('local setup', () => {
  const base = {
    stage: 'build',
    product: ['database'],
    topic: ['sql'],
    interface: 'cli',
  };

  it('allows a preinstalled CLI with or without a running stack', () => {
    expect(
      evalFrontmatterSchema.safeParse({
        ...base,
        preinstallCli: true,
        startLocalStack: false,
      }).success
    ).toBe(true);
    expect(
      evalFrontmatterSchema.safeParse({
        ...base,
        preinstallCli: true,
        startLocalStack: true,
      }).success
    ).toBe(true);
  });

  it('accepts quoted booleans and a stopped stack without the CLI', () => {
    expect(
      evalFrontmatterSchema.parse({
        ...base,
        preinstallCli: 'true',
        startLocalStack: 'true',
      }).startLocalStack
    ).toBe(true);
    expect(
      evalFrontmatterSchema.parse({
        ...base,
        preinstallCli: false,
        startLocalStack: 'false',
      }).startLocalStack
    ).toBe(false);
  });

  it('rejects starting the stack without preinstalling the CLI', () => {
    expect(
      evalFrontmatterSchema.safeParse({
        ...base,
        preinstallCli: false,
        startLocalStack: true,
      }).success
    ).toBe(false);
  });

  it('requires CLI evals to declare whether the harness installs the CLI', () => {
    expect(() => evalFrontmatterSchema.parse(base)).toThrow(
      'CLI evals must set preinstallCli to true or false.'
    );
    expect(
      evalFrontmatterSchema.parse({ ...base, interface: 'mcp' })
    ).toMatchObject({
      interface: 'mcp',
    });
  });

  it.each(['mcp', 'rest'])(
    'rejects CLI preinstallation for %s evals',
    (kind) => {
      expect(() =>
        evalFrontmatterSchema.parse({
          ...base,
          interface: kind,
          preinstallCli: true,
          startLocalStack: false,
        })
      ).toThrow('preinstallCli: true requires interface: cli');
    }
  );

  it('requires a stack choice when the harness installs the CLI', () => {
    expect(() =>
      evalFrontmatterSchema.parse({ ...base, preinstallCli: true })
    ).toThrow(
      'Set startLocalStack to true or false when preinstallCli is true.'
    );
    expect(
      evalFrontmatterSchema.parse({ ...base, preinstallCli: false })
        .startLocalStack
    ).toBeUndefined();
  });
});

describe('customMetadata frontmatter', () => {
  const base = {
    stage: 'build',
    product: ['database'],
    topic: ['sql'],
    interface: 'cli',
    preinstallCli: false,
  };

  it('passes the object through unchanged', () => {
    const customMetadata = { area: 'local-stacks', nested: { a: 1 } };
    expect(
      evalFrontmatterSchema.parse({ ...base, customMetadata }).customMetadata
    ).toEqual(customMetadata);
  });

  it('stays undefined when absent', () => {
    expect(evalFrontmatterSchema.parse(base).customMetadata).toBeUndefined();
  });

  it('rejects a non-object', () => {
    for (const customMetadata of ['local-stacks', ['a'], 3, null]) {
      expect(
        evalFrontmatterSchema.safeParse({ ...base, customMetadata }).success
      ).toBe(false);
    }
  });

  it('is kept in result files', () => {
    const parsed = rawEvalResultSchema.parse({
      experiment: 'e',
      eval: 'x',
      interface: 'cli',
      customMetadata: { area: 'local-stacks' },
    });
    expect(parsed.customMetadata).toEqual({ area: 'local-stacks' });
  });
});

describe('arms frontmatter', () => {
  const base = {
    stage: 'build',
    product: 'database',
    topic: 'sql',
    interface: 'cli',
    preinstallCli: true,
    startLocalStack: false,
  };

  it('defaults to every arm and keeps listed ids verbatim', () => {
    expect(evalFrontmatterSchema.parse(base).arms).toBeUndefined();
    expect(
      evalFrontmatterSchema.parse({ ...base, arms: ['ns-full', ' Flag '] }).arms
    ).toEqual(['ns-full', 'flag']);
    expect(
      evalFrontmatterSchema.parse({ ...base, arms: 'inplace' }).arms
    ).toEqual(['inplace']);
  });

  it('rejects an empty list and ids that are not path-safe', () => {
    expect(() => evalFrontmatterSchema.parse({ ...base, arms: [] })).toThrow();
    expect(() =>
      evalFrontmatterSchema.parse({ ...base, arms: ['ns_full/x'] })
    ).toThrow();
  });
});

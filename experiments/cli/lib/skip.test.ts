import type { EvalMetadata } from '@supabase-evals/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skipUnlessCli, skipUnlessDockerless } from './skip.js';

const baseMetadata: EvalMetadata = {
  stage: 'build',
  product: ['database'],
  topic: ['sdk'],
  interface: 'cli',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

function stubStaging(configured: boolean) {
  vi.stubEnv(
    'SUPABASE_EVALS_STAGING_ACCESS_TOKEN',
    configured ? 'sbp_token' : ''
  );
  vi.stubEnv('SUPABASE_EVALS_STAGING_ORG_ID', configured ? 'org' : '');
}

describe('skipUnlessCli', () => {
  it('runs a cli eval that is not hosted-linked', () => {
    expect(skipUnlessCli({ id: 'e', metadata: baseMetadata })).toBe(false);
  });

  it('skips a non-cli eval', () => {
    expect(
      skipUnlessCli({
        id: 'e',
        metadata: { ...baseMetadata, interface: 'mcp' },
      })
    ).toBe(true);
  });

  it('skips a hosted-linked eval', () => {
    expect(
      skipUnlessCli({
        id: 'e',
        metadata: { ...baseMetadata, hostedProject: true },
      })
    ).toBe(true);
  });

  it('skips a staging eval when staging is not configured', () => {
    stubStaging(false);
    expect(
      skipUnlessCli({
        id: 'e',
        metadata: { ...baseMetadata, hostedProject: 'staging' },
      })
    ).toBe(true);
  });

  it('runs a staging eval when staging is configured', () => {
    stubStaging(true);
    expect(
      skipUnlessCli({
        id: 'e',
        metadata: { ...baseMetadata, hostedProject: 'staging' },
      })
    ).toBe(false);
  });

  it('runs a cli eval with hostedProject explicitly false', () => {
    expect(
      skipUnlessCli({
        id: 'e',
        metadata: { ...baseMetadata, hostedProject: false },
      })
    ).toBe(false);
  });
});

describe('skipUnlessDockerless', () => {
  const dockerlessMetadata: EvalMetadata = {
    ...baseMetadata,
    needsDocker: false,
    startLocalStack: false,
  };

  it('runs a cli eval that needs no Docker and has no pre-started stack', () => {
    expect(
      skipUnlessDockerless({ id: 'e', metadata: dockerlessMetadata })
    ).toBe(false);
  });

  it('skips a non-cli eval', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, interface: 'mcp' },
      })
    ).toBe(true);
  });

  it('skips a hosted-linked eval', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, hostedProject: true },
      })
    ).toBe(true);
  });

  it('runs a dockerless staging eval when staging is configured', () => {
    stubStaging(true);
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, hostedProject: 'staging' },
      })
    ).toBe(false);
  });

  it('skips a dockerless staging eval when staging is not configured', () => {
    stubStaging(false);
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, hostedProject: 'staging' },
      })
    ).toBe(true);
  });

  it('skips an eval that needs Docker', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, needsDocker: true },
      })
    ).toBe(true);
  });

  it('skips an eval whose needsDocker is unset (defaults to true)', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...baseMetadata, startLocalStack: false },
      })
    ).toBe(true);
  });

  it('skips an eval whose stack is already running', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, startLocalStack: true },
      })
    ).toBe(true);
  });

  it('runs a Dockerless eval when the agent installs the CLI', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...baseMetadata, needsDocker: false, preinstallCli: false },
      })
    ).toBe(false);
  });
});

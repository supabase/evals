import type { EvalMetadata } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import {
  PARKED_HOSTED_EVAL_IDS,
  skipUnlessCli,
  skipUnlessDockerless,
} from './skip.js';

const baseMetadata: EvalMetadata = {
  stage: 'build',
  product: ['database'],
  topic: ['sdk'],
  interface: 'cli',
};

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

  it('runs a hosted-linked cli eval', () => {
    expect(
      skipUnlessCli({
        id: 'e',
        metadata: { ...baseMetadata, hostedProject: true },
      })
    ).toBe(false);
  });

  it('skips a parked eval id', () => {
    for (const id of PARKED_HOSTED_EVAL_IDS) {
      expect(skipUnlessCli({ id, metadata: baseMetadata })).toBe(true);
    }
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

  it('skips a hosted-linked eval because a Docker-less sandbox cannot link a project', () => {
    expect(
      skipUnlessDockerless({
        id: 'e',
        metadata: { ...dockerlessMetadata, hostedProject: true },
      })
    ).toBe(true);
  });

  it('skips a parked eval id', () => {
    expect(
      skipUnlessDockerless({
        id: 'deploy-auth-001-push-config-change',
        metadata: dockerlessMetadata,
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

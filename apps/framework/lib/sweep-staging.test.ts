import { afterEach, describe, expect, it, vi } from 'vitest';
import { runStagingSweep } from './sweep-staging.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('runStagingSweep', () => {
  it('requires a run id or an age', async () => {
    await expect(runStagingSweep([], {})).rejects.toThrow(
      /--run-id <id> and\/or --older-than-minutes/
    );
  });

  it('rejects a non-positive age', async () => {
    await expect(
      runStagingSweep(['--older-than-minutes', '0'], {})
    ).rejects.toThrow(/positive integer/);
  });

  it('exits 0 without a request when staging is unconfigured', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(runStagingSweep(['--run-id', 'local'], {})).resolves.toBe(0);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/not configured/));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

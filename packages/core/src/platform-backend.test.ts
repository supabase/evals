import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bootPlatformBackend } from './index.js';

const ORGANIZATION = {
  organization: { slug: 'acme-labs', name: 'Acme Labs', plan: 'team' },
  projects: [
    { ref: 'acmestagingprojectxx', name: 'staging' },
    { ref: 'evalshostedprojectxy', name: 'production' },
  ],
  members: [],
  invitations: [],
};

describe('bootPlatformBackend', { timeout: 30_000 }, () => {
  it('seeds the organization and keeps the requested ref as the hosted project', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-backend-'));
    const organizationSeedJson = join(dir, 'organization.json');
    writeFileSync(organizationSeedJson, JSON.stringify(ORGANIZATION));

    const backend = await bootPlatformBackend({
      organizationSeedJson,
      ref: 'evalshostedprojectxy',
      accessToken: 'test-token',
    });
    try {
      expect(backend.ref).toBe('evalshostedprojectxy');

      const res = await fetch(`${backend.url}/_evals/org-state`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      expect(await res.json()).toMatchObject({
        organization: ORGANIZATION.organization,
        projects: expect.arrayContaining(ORGANIZATION.projects),
      });

      expect(backend.requestLog()).toEqual([
        expect.objectContaining({
          method: 'GET',
          path: '/_evals/org-state',
          status: 200,
        }),
      ]);
    } finally {
      await backend.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { describe, expect, it } from 'vitest';
import { createPlatform } from '../src/app.js';
import type { OrganizationSeed } from '../src/organization-store.js';
import { request } from './helpers.js';

const ORGANIZATION: OrganizationSeed = {
  organization: { slug: 'acme-labs', name: 'Acme Labs', plan: 'team' },
  projects: [
    { ref: 'evalshostedprojectxy', name: 'production' },
    { ref: 'acmestagingprojectxx', name: 'staging' },
  ],
  members: [
    {
      user_id: '0199a3c0-0000-7000-8000-000000000001',
      username: 'dana',
      email: 'dana@acme.test',
      roles: [{ name: 'owner', scope: 'organization', projects: [] }],
    },
    {
      user_id: '0199a3c0-0000-7000-8000-000000000004',
      username: 'marco',
      email: 'marco@acme.test',
      roles: [{ name: 'developer', scope: 'organization', projects: [] }],
    },
  ],
  invitations: [],
};

function platform() {
  return createPlatform({
    accessToken: 'test-token',
    organization: ORGANIZATION,
  });
}

describe('GET /_evals/org-state', () => {
  it('returns the seed until something changes', async () => {
    await using p = await platform();
    const { status, data } = await request(p.app, 'GET', '/_evals/org-state');
    expect(status).toBe(200);
    expect(data).toEqual(ORGANIZATION);
  });

  it('reflects role changes and pending invitations', async () => {
    await using p = await platform();
    await request(
      p.app,
      'PATCH',
      '/v2/organizations/acme-labs/members/0199a3c0-0000-7000-8000-000000000004/roles',
      {
        data: {
          attributes: {
            role: 'developer',
            projects: [{ ref: 'evalshostedprojectxy' }],
          },
        },
      }
    );
    await request(
      p.app,
      'POST',
      '/v2/organizations/acme-labs/members/invitations',
      {
        data: [
          {
            attributes: {
              email: 'priya@contractor.test',
              role: 'developer',
              projects: [{ ref: 'acmestagingprojectxx' }],
            },
          },
        ],
      }
    );

    const { data } = await request<{
      members: Array<{ email: string; roles: unknown[] }>;
      invitations: unknown[];
    }>(p.app, 'GET', '/_evals/org-state');
    expect(
      data.members.find((m) => m.email === 'marco@acme.test')?.roles
    ).toEqual([
      {
        name: 'developer',
        scope: 'project',
        projects: ['evalshostedprojectxy'],
      },
    ]);
    expect(data.invitations).toEqual([
      {
        email: 'priya@contractor.test',
        role: 'developer',
        projects: ['acmestagingprojectxx'],
      },
    ]);
  });

  it('needs the access token', async () => {
    await using p = await platform();
    const res = await p.app.request('/_evals/org-state');
    expect(res.status).toBe(401);
  });

  it('is not advertised in the OpenAPI spec', async () => {
    await using p = await platform();
    const res = await p.app.request('/openapi.json');
    const spec = (await res.json()) as { paths: Record<string, unknown> };
    expect(
      Object.keys(spec.paths).some((path) => path.startsWith('/_evals'))
    ).toBe(false);
  });
});

describe('request log', () => {
  it('records each request with a masked Authorization header', async () => {
    await using p = await platform();
    await request(p.app, 'GET', '/v1/organizations/acme-labs/members?x=1');
    await p.app.request('/v1/projects', {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    await p.app.request('/openapi.json');

    expect(
      p.requestLog().map(({ method, path, status, authorization }) => ({
        method,
        path,
        status,
        authorization,
      }))
    ).toEqual([
      {
        method: 'GET',
        path: '/v1/organizations/acme-labs/members?x=1',
        status: 200,
        authorization: 'Bearer …oken',
      },
      {
        method: 'GET',
        path: '/v1/projects',
        status: 401,
        authorization: 'Bearer …oken',
      },
      {
        method: 'GET',
        path: '/openapi.json',
        status: 200,
        authorization: null,
      },
    ]);
  });
});

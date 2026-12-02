import { describe, expect, it } from 'vitest';
import { createPlatform } from '../src/app.js';
import {
  MARCO,
  organizationSeed,
  PRODUCTION,
  request,
  STAGING,
} from './helpers.js';

const ORGANIZATION = organizationSeed();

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
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      {
        data: {
          type: 'organization_member_role',
          attributes: {
            role: 'developer',
            projects: [{ ref: PRODUCTION }],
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
            type: 'organization_invitation',
            attributes: {
              email: 'priya@contractor.test',
              role: 'developer',
              projects: [{ ref: STAGING }],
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
        projects: [PRODUCTION],
      },
    ]);
    expect(data.invitations).toEqual([
      {
        email: 'priya@contractor.test',
        role: 'developer',
        projects: [STAGING],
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

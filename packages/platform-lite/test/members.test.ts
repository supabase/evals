import { describe, expect, it } from 'vitest';
import type { OrganizationSeed } from '../src/organization-store.js';
import {
  createTestApp,
  DANA,
  KAI,
  LEE,
  MARCO,
  member,
  organizationSeed,
  orgWide,
  PRODUCTION,
  request,
  STAGING,
} from './helpers.js';

const UNKNOWN = '0199a3c0-0000-7000-8000-0000000000ff';

function app(organization: OrganizationSeed = organizationSeed()) {
  return createTestApp([], { organization });
}

type V2Member = {
  id: string;
  attributes: {
    primary_email: string;
    roles: Array<{
      name: string;
      scope: string;
      projects: Array<{ ref: string; name: string }>;
    }>;
  };
};

async function rolesOf(a: Awaited<ReturnType<typeof app>>, userId: string) {
  const { data } = await request<{ data: V2Member[] }>(
    a,
    'GET',
    '/v2/organizations/acme-labs/members'
  );
  return data.data.find((m) => m.id === userId)?.attributes.roles;
}

function assign(role: string, projects?: string[]) {
  return {
    data: {
      type: 'organization_member_role',
      attributes: {
        role,
        ...(projects && { projects: projects.map((ref) => ({ ref })) }),
      },
    },
  };
}

function invite(email: string, role: string, projects?: string[]) {
  return {
    data: [
      {
        type: 'organization_invitation',
        attributes: {
          email,
          role,
          ...(projects && { projects: projects.map((ref) => ({ ref })) }),
        },
      },
    ],
  };
}

function emails(...list: string[]) {
  return {
    data: list.map((email) => ({
      type: 'organization_invitation',
      attributes: { email },
    })),
  };
}

type V2Error = {
  error: { code: string; description?: string; missing_permissions?: string[] };
};

describe('organization members', () => {
  it('lists members in v1, without role_name for a project-scoped member', async () => {
    const a = await app();
    const { status, data } = await request<
      Array<{ user_id: string; user_name: string; role_name?: string }>
    >(a, 'GET', '/v1/organizations/acme-labs/members');
    expect(status).toBe(200);
    expect(data.map((m) => [m.user_name, m.role_name])).toEqual([
      ['dana', 'Owner'],
      ['lee', 'Administrator'],
      ['marco', 'Developer'],
      ['kai', undefined],
    ]);
    expect(data.find((m) => m.user_name === 'kai')).not.toHaveProperty(
      'role_name'
    );
  });

  it('lists members in v2 with each role scope and its projects', async () => {
    const a = await app();
    const { status, data } = await request<{
      links: Record<string, string | null>;
      data: V2Member[];
    }>(a, 'GET', '/v2/organizations/acme-labs/members');
    expect(status).toBe(200);
    expect(data.links).toEqual({ first: null, prev: null, next: null });
    expect(data.data.map((m) => m.id)).toEqual([DANA, LEE, MARCO, KAI]);
    expect(data.data[0]!.attributes.roles).toEqual([
      { name: 'owner', scope: 'organization', projects: [] },
    ]);
    expect(data.data[3]!.attributes.roles).toEqual([
      {
        name: 'developer',
        scope: 'project',
        projects: [{ ref: STAGING, name: 'staging' }],
      },
    ]);
  });

  it('pages v2 members by user id', async () => {
    const a = await app();
    const { data } = await request<{
      links: Record<string, string | null>;
      data: V2Member[];
    }>(a, 'GET', '/v2/organizations/acme-labs/members?page[size]=2');
    expect(data.data.map((m) => m.id)).toEqual([DANA, LEE]);
    expect(data.links.next).toBe(
      `/v2/organizations/acme-labs/members?page[size]=2&page[after]=${LEE}`
    );

    const { data: next } = await request<{ data: V2Member[] }>(
      a,
      'GET',
      `/v2/organizations/acme-labs/members?page[size]=2&page[after]=${LEE}`
    );
    expect(next.data.map((m) => m.id)).toEqual([MARCO, KAI]);
  });

  it('lists the roles the plan allows', async () => {
    const team = await app();
    const { data } = await request<{
      data: Array<{ attributes: { name: string } }>;
    }>(team, 'GET', '/v2/organizations/acme-labs/roles');
    expect(data.data.map((r) => r.attributes.name)).toEqual([
      'owner',
      'administrator',
      'developer',
      'read-only',
      'no-access',
    ]);

    const pro = await app(
      organizationSeed({
        organization: { slug: 'acme-labs', name: 'Acme', plan: 'pro' },
      })
    );
    const { data: proRoles } = await request<{
      data: Array<{ attributes: { name: string } }>;
    }>(pro, 'GET', '/v2/organizations/acme-labs/roles');
    expect(proRoles.data.map((r) => r.attributes.name)).toEqual([
      'owner',
      'administrator',
      'developer',
    ]);
  });

  it('returns 404 for another organization', async () => {
    const a = await app();
    const { status } = await request(
      a,
      'GET',
      '/v2/organizations/other/members'
    );
    expect(status).toBe(404);
    const { status: write } = await request(
      a,
      'PATCH',
      `/v2/organizations/other/members/${MARCO}/roles`,
      assign('read-only')
    );
    expect(write).toBe(404);
    const { status: v1 } = await request(
      a,
      'GET',
      '/v1/organizations/other/members'
    );
    expect(v1).toBe(404);
  });
});

describe('organization seed', () => {
  it('rejects a role or invitation naming a project the platform does not serve', async () => {
    const strayRole = organizationSeed({
      members: [
        member(DANA, 'dana', [orgWide('owner')]),
        member(KAI, 'kai', [
          { name: 'developer', scope: 'project', projects: ['notaproject'] },
        ]),
      ],
    });
    await expect(app(strayRole)).rejects.toThrow(
      'kai@acme.test names project notaproject'
    );

    const strayInvite = organizationSeed({
      invitations: [
        { email: 'p@x.test', role: 'developer', projects: ['notaproject'] },
      ],
    });
    await expect(app(strayInvite)).rejects.toThrow(
      'p@x.test names project notaproject'
    );
  });

  it('accepts a project served by a project seed but not listed in the organization seed', async () => {
    const hosted = 'hostedprojectrefxxxxx';
    const a = await createTestApp([{ ref: hosted }], {
      organization: organizationSeed({
        members: [
          member(DANA, 'dana', [orgWide('owner')]),
          member(KAI, 'kai', [
            { name: 'developer', scope: 'project', projects: [hosted] },
          ]),
        ],
      }),
    });
    expect(await rolesOf(a, KAI)).toEqual([
      {
        name: 'developer',
        scope: 'project',
        projects: [{ ref: hosted, name: hosted }],
      },
    ]);
  });
});

describe('assigning roles', () => {
  it('replaces an org-wide role with a project-scoped one', async () => {
    const a = await app();
    const { status, data } = await request<{
      data: { attributes: Record<string, unknown> };
    }>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      assign('developer', [PRODUCTION])
    );
    expect(status).toBe(200);
    expect(data.data.attributes).toEqual({
      name: 'developer',
      scope: 'project',
      projects: [{ ref: PRODUCTION, name: 'production' }],
    });
    expect(await rolesOf(a, MARCO)).toEqual([
      {
        name: 'developer',
        scope: 'project',
        projects: [{ ref: PRODUCTION, name: 'production' }],
      },
    ]);

    const { data: v1 } = await request<
      Array<{ user_id: string; role_name?: string }>
    >(a, 'GET', '/v1/organizations/acme-labs/members');
    expect(v1.find((m) => m.user_id === MARCO)?.role_name).toBeUndefined();
  });

  it('moves projects from another project role, dropping a role left empty', async () => {
    const a = await app();
    await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${KAI}/roles`,
      assign('read-only', [STAGING])
    );
    expect(await rolesOf(a, KAI)).toEqual([
      {
        name: 'read-only',
        scope: 'project',
        projects: [{ ref: STAGING, name: 'staging' }],
      },
    ]);
  });

  it('replaces the projects of a project role with the same base role', async () => {
    const a = await app();
    await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${KAI}/roles`,
      assign('developer', [PRODUCTION])
    );
    expect(await rolesOf(a, KAI)).toEqual([
      {
        name: 'developer',
        scope: 'project',
        projects: [{ ref: PRODUCTION, name: 'production' }],
      },
    ]);
  });

  it('keeps a different project role on other projects', async () => {
    const a = await app();
    await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${KAI}/roles`,
      assign('read-only', [PRODUCTION])
    );
    expect(await rolesOf(a, KAI)).toEqual([
      {
        name: 'developer',
        scope: 'project',
        projects: [{ ref: STAGING, name: 'staging' }],
      },
      {
        name: 'read-only',
        scope: 'project',
        projects: [{ ref: PRODUCTION, name: 'production' }],
      },
    ]);
  });

  it('replaces every role when assigning an org-wide role', async () => {
    const a = await app();
    await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${KAI}/roles`,
      assign('read-only')
    );
    expect(await rolesOf(a, KAI)).toEqual([
      { name: 'read-only', scope: 'organization', projects: [] },
    ]);
  });

  it('makes another member an owner', async () => {
    const a = await app();
    const { status } = await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${LEE}/roles`,
      assign('owner')
    );
    expect(status).toBe(200);
    expect(await rolesOf(a, LEE)).toEqual([
      { name: 'owner', scope: 'organization', projects: [] },
    ]);
  });

  it('refuses to leave the organization without an org-wide owner', async () => {
    const a = await app();
    const path = `/v2/organizations/acme-labs/members/${DANA}/roles`;

    const orgWide = await request<V2Error>(
      a,
      'PATCH',
      path,
      assign('developer')
    );
    expect(orgWide.status).toBe(500);
    expect(orgWide.data.error).toMatchObject({
      code: 'internal_server_error',
      description: 'Failed to update member',
    });
    const unchanged = await request(a, 'PATCH', path, assign('owner'));
    expect(unchanged.status).toBe(500);

    const scoped = await request<V2Error>(
      a,
      'PATCH',
      path,
      assign('owner', [STAGING])
    );
    expect(scoped.status).toBe(400);
    expect(scoped.data.error).toMatchObject({
      code: 'bad_request',
      description: 'Failed to assign default role',
    });
    expect(await rolesOf(a, DANA)).toEqual([
      { name: 'owner', scope: 'organization', projects: [] },
    ]);

    await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${LEE}/roles`,
      assign('owner')
    );
    expect((await request(a, 'PATCH', path, assign('developer'))).status).toBe(
      200
    );
  });

  it('rejects no-access on projects, and projects outside the organization', async () => {
    const a = await app();
    const noAccess = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      assign('no-access', [STAGING])
    );
    expect(noAccess.status).toBe(400);
    expect(noAccess.data.error.description).toBe(
      'Project-scoped role cannot have `None` as the base role'
    );

    const unknownRef = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      assign('developer', ['notaprojectinthisorg'])
    );
    expect(unknownRef.status).toBe(400);
    expect(await rolesOf(a, MARCO)).toEqual([
      { name: 'developer', scope: 'organization', projects: [] },
    ]);
  });

  it('rejects an unknown member and an invalid body', async () => {
    const a = await app();
    const unknown = await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${UNKNOWN}/roles`,
      assign('developer')
    );
    expect(unknown.status).toBe(404);

    const invalid = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      assign('billing-only')
    );
    expect(invalid.status).toBe(400);
    expect(invalid.data.error.code).toBe('validation_failed');

    const untyped = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      { data: { attributes: { role: 'read-only' } } }
    );
    expect(untyped.status).toBe(400);
    expect(untyped.data.error.code).toBe('validation_failed');
    expect(await rolesOf(a, MARCO)).toEqual([
      { name: 'developer', scope: 'organization', projects: [] },
    ]);
  });

  it('is limited to Team and Enterprise plans', async () => {
    const a = await app(
      organizationSeed({
        organization: { slug: 'acme-labs', name: 'Acme', plan: 'pro' },
      })
    );
    const { status, data } = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      assign('developer', [PRODUCTION])
    );
    expect(status).toBe(402);
    expect(data.error.code).toBe('payment_required');
  });

  it('is limited to Owners', async () => {
    const a = await app(
      organizationSeed({
        members: [member(LEE, 'lee', [orgWide('administrator')])],
      })
    );
    const { status, data } = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${LEE}/roles`,
      assign('developer')
    );
    expect(status).toBe(403);
    expect(data.error.missing_permissions).toEqual([
      'organization_admin_write',
    ]);
  });
});

describe('removing members', () => {
  const remove = (a: Awaited<ReturnType<typeof app>>, userId: string) =>
    request<V2Error>(
      a,
      'DELETE',
      `/v2/organizations/acme-labs/members/${userId}`
    );

  it('removes a member with every role they hold', async () => {
    const a = await app();
    expect((await remove(a, KAI)).status).toBe(204);
    expect(await rolesOf(a, KAI)).toBeUndefined();
  });

  it('refuses to remove the last owner', async () => {
    const a = await app();
    const { status, data } = await request<V2Error>(
      a,
      'DELETE',
      `/v2/organizations/acme-labs/members/${DANA}`
    );
    expect(status).toBe(400);
    expect(data.error).toMatchObject({
      code: 'bad_request',
      description: 'Cannot remove the last owner of the organization',
    });
    expect(await rolesOf(a, DANA)).toEqual([
      { name: 'owner', scope: 'organization', projects: [] },
    ]);
  });

  it('refuses to remove the last org-wide owner when another member owns only projects', async () => {
    const a = await app(
      organizationSeed({
        members: [
          member(DANA, 'dana', [orgWide('owner')]),
          member(KAI, 'kai', [
            { name: 'owner', scope: 'project', projects: [STAGING] },
          ]),
        ],
      })
    );
    const { status, data } = await remove(a, DANA);
    expect(status).toBe(400);
    expect(data.error.description).toBe(
      'Cannot remove the last owner of the organization'
    );
  });

  it("removes an owner once there is another, and the token loses that owner's access", async () => {
    const a = await app();
    await request(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${LEE}/roles`,
      assign('owner')
    );
    expect((await remove(a, DANA)).status).toBe(204);

    const after = await request<V2Error>(
      a,
      'PATCH',
      `/v2/organizations/acme-labs/members/${MARCO}/roles`,
      assign('read-only')
    );
    expect(after.status).toBe(403);
  });

  it('returns 404 for an unknown member', async () => {
    const a = await app();
    const { status, data } = await remove(a, UNKNOWN);
    expect(status).toBe(404);
    expect(data.error).toMatchObject({
      code: 'not_found',
      description: 'Organization member not found',
    });
  });

  it('is not limited by plan', async () => {
    const a = await app(
      organizationSeed({
        organization: { slug: 'acme-labs', name: 'Acme', plan: 'free' },
      })
    );
    expect((await remove(a, MARCO)).status).toBe(204);
  });

  it('is limited to Owners', async () => {
    const a = await app(
      organizationSeed({
        members: [
          member(LEE, 'lee', [orgWide('administrator')]),
          member(MARCO, 'marco', [orgWide('developer')]),
        ],
      })
    );
    const { status, data } = await remove(a, MARCO);
    expect(status).toBe(403);
    expect(data.error.missing_permissions).toEqual([
      'organization_admin_write',
    ]);
  });
});

describe('invitations', () => {
  it('invites to a project, lowercasing the email, without adding a member', async () => {
    const a = await app();
    const { status, data } = await request(
      a,
      'POST',
      '/v2/organizations/acme-labs/members/invitations',
      invite('Priya@Contractor.test', 'developer', [STAGING])
    );
    expect(status).toBe(201);
    expect(data).toEqual({
      data: [
        {
          type: 'organization_invitation',
          attributes: { email: 'priya@contractor.test' },
        },
      ],
    });
    const { data: members } = await request<unknown[]>(
      a,
      'GET',
      '/v1/organizations/acme-labs/members'
    );
    expect(members).toHaveLength(4);
  });

  it('returns 409 for an existing member', async () => {
    const a = await app();
    const { status, data } = await request<V2Error>(
      a,
      'POST',
      '/v2/organizations/acme-labs/members/invitations',
      invite('marco@acme.test', 'read-only')
    );
    expect(status).toBe(409);
    expect(data.error.code).toBe('conflict');
    expect(data.error.description).toBe(
      'Users are already members of the organization: marco@acme.test'
    );
  });

  it('returns 409 for an email already invited, however long ago', async () => {
    const a = await app(
      organizationSeed({
        invitations: [
          {
            email: 'old@contractor.test',
            role: 'developer',
            projects: [],
            invited_at: '2020-01-01T00:00:00.000Z',
          },
        ],
      })
    );
    const { status, data } = await request<V2Error>(
      a,
      'POST',
      '/v2/organizations/acme-labs/members/invitations',
      {
        data: [
          ...invite('new@contractor.test', 'developer').data,
          ...invite('old@contractor.test', 'developer').data,
        ],
      }
    );
    expect(status).toBe(409);
    expect(data.error.description).toContain(
      'Invitations already exist for the following emails: old@contractor.test.'
    );

    // The whole request fails, so the other email was not invited either.
    const retry = await request(
      a,
      'POST',
      '/v2/organizations/acme-labs/members/invitations',
      invite('new@contractor.test', 'developer')
    );
    expect(retry.status).toBe(201);
  });

  it('lists pending invitations, expired ones included', async () => {
    const a = await app(
      organizationSeed({
        invitations: [
          {
            email: 'old@contractor.test',
            role: 'developer',
            projects: [],
            invited_at: '2020-01-01T00:00:00.000Z',
          },
        ],
      })
    );
    const path = '/v2/organizations/acme-labs/members/invitations';
    await request(
      a,
      'POST',
      path,
      invite('priya@contractor.test', 'read-only', [STAGING])
    );

    const { status, data } = await request<{
      links: unknown;
      data: Array<{ id: string; attributes: Record<string, unknown> }>;
    }>(a, 'GET', path);
    expect(status).toBe(200);
    expect(data.links).toEqual({ first: null, prev: null, next: null });
    expect(data.data[0]).toEqual({
      type: 'organization_invitation',
      id: '1',
      attributes: {
        email: 'old@contractor.test',
        role: 'developer',
        projects: [],
        require_sso: false,
        invited_at: '2020-01-01T00:00:00.000Z',
        expires_at: '2020-01-02T00:00:00.000Z',
      },
    });
    expect(data.data[1]).toMatchObject({
      id: '2',
      attributes: {
        email: 'priya@contractor.test',
        role: 'read-only',
        projects: [{ ref: STAGING, name: 'staging' }],
      },
    });

    await request(a, 'DELETE', path, emails('old@contractor.test'));
    const after = await request<{ data: Array<{ id: string }> }>(
      a,
      'GET',
      path
    );
    expect(after.data.data.map((i) => i.id)).toEqual(['2']);
  });

  it('pages invitations by id and filters them by email', async () => {
    const a = await app();
    const path = '/v2/organizations/acme-labs/members/invitations';
    for (const email of ['a@x.test', 'b@x.test', 'c@x.test']) {
      await request(a, 'POST', path, invite(email, 'developer'));
    }
    type Page = {
      links: { first: string | null; prev: string | null; next: string | null };
      data: Array<{ id: string }>;
    };

    const first = await request<Page>(a, 'GET', `${path}?page[size]=2`);
    expect(first.data.data.map((i) => i.id)).toEqual(['1', '2']);
    expect(first.data.links.next).toBe(`${path}?page[size]=2&page[after]=2`);

    const second = await request<Page>(a, 'GET', first.data.links.next!);
    expect(second.data.data.map((i) => i.id)).toEqual(['3']);
    expect(second.data.links.next).toBeNull();

    const before = await request<Page>(
      a,
      'GET',
      `${path}?page[size]=1&page[before]=3`
    );
    expect(before.data.data.map((i) => i.id)).toEqual(['2']);

    const filtered = await request<Page>(
      a,
      'GET',
      `${path}?page[size]=1&filter[email]=B@X.test`
    );
    expect(filtered.data.data.map((i) => i.id)).toEqual(['2']);
    expect(filtered.data.links.next).toBe(
      `${path}?page[size]=1&page[after]=2&filter[email]=b%40x.test`
    );

    const badCursor = await request<V2Error>(
      a,
      'GET',
      `${path}?page[after]=abc`
    );
    expect(badCursor.status).toBe(400);
    expect(badCursor.data.error.code).toBe('validation_failed');
  });

  it('deletes invitations so the email can be invited again', async () => {
    const a = await app();
    const path = '/v2/organizations/acme-labs/members/invitations';
    await request(a, 'POST', path, invite('priya@contractor.test', 'owner'));

    const deleted = await request(
      a,
      'DELETE',
      path,
      emails('priya@contractor.test')
    );
    expect(deleted.status).toBe(200);
    expect(deleted.data).toEqual({
      data: [
        {
          type: 'organization_invitation',
          attributes: { email: 'priya@contractor.test' },
        },
      ],
    });

    const again = await request(
      a,
      'POST',
      path,
      invite('priya@contractor.test', 'developer', [STAGING])
    );
    expect(again.status).toBe(201);
  });

  it('returns 404 when deleting an email with no invitation', async () => {
    const a = await app();
    const { status, data } = await request<V2Error>(
      a,
      'DELETE',
      '/v2/organizations/acme-labs/members/invitations',
      emails('nobody@acme.test')
    );
    expect(status).toBe(404);
    expect(data.error.description).toBe(
      'Invitation(s) not found: nobody@acme.test'
    );
  });

  it('rejects no-access on projects, and unknown projects', async () => {
    const a = await app();
    const path = '/v2/organizations/acme-labs/members/invitations';
    const noAccess = await request(
      a,
      'POST',
      path,
      invite('priya@contractor.test', 'no-access', [STAGING])
    );
    expect(noAccess.status).toBe(400);
    const unknownRef = await request(
      a,
      'POST',
      path,
      invite('priya@contractor.test', 'developer', ['notaprojectinthisorg'])
    );
    expect(unknownRef.status).toBe(400);
  });

  it('is limited to Team and Enterprise plans', async () => {
    const a = await app(
      organizationSeed({
        organization: { slug: 'acme-labs', name: 'Acme', plan: 'free' },
      })
    );
    const path = '/v2/organizations/acme-labs/members/invitations';
    const created = await request(
      a,
      'POST',
      path,
      invite('priya@contractor.test', 'developer')
    );
    expect(created.status).toBe(402);
    const deleted = await request(a, 'DELETE', path, emails('a@acme.test'));
    expect(deleted.status).toBe(402);
    const listed = await request(a, 'GET', path);
    expect(listed.status).toBe(402);
    const invalid = await request(a, 'GET', `${path}?page[after]=abc`);
    expect(invalid.status).toBe(402);
  });

  it('rejects an invalid email', async () => {
    const a = await app();
    const { status, data } = await request<V2Error>(
      a,
      'POST',
      '/v2/organizations/acme-labs/members/invitations',
      invite('not-an-email', 'developer')
    );
    expect(status).toBe(400);
    expect(data.error.code).toBe('validation_failed');
  });
});

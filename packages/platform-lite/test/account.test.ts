import { describe, it, expect } from 'vitest';
import { createTestApp, request } from './helpers.js';

describe('account', () => {
  it('creates a project and retrieves it', async () => {
    const app = await createTestApp();

    const { status: createStatus, data: created } = await request<{
      ref: string;
      name: string;
      status: string;
    }>(app, 'POST', '/v1/projects', {
      name: 'test-project',
      organization_slug: 'default-org',
      region: 'us-east-1',
      db_pass: 'secret',
    });
    expect(createStatus).toBe(201);
    expect(created.name).toBe('test-project');
    expect(created.ref).toBeTruthy();

    const { status: getStatus, data: fetched } = await request<{
      ref: string;
      name: string;
    }>(app, 'GET', `/v1/projects/${created.ref}`);
    expect(getStatus).toBe(200);
    expect(fetched.ref).toBe(created.ref);
    expect(fetched.name).toBe('test-project');
  });

  it('transitions status on pause and restore', async () => {
    const app = await createTestApp([{ ref: 'my-proj', name: 'My Project' }]);

    const { data: paused } = await request<{ message: string }>(
      app,
      'POST',
      '/v1/projects/my-proj/pause'
    );
    expect(paused.message).toContain('paused');

    const { data: after } = await request<{ status: string }>(
      app,
      'GET',
      '/v1/projects/my-proj'
    );
    expect(after.status).toBe('INACTIVE');

    await request(app, 'POST', '/v1/projects/my-proj/restore');
    const { data: restored } = await request<{ status: string }>(
      app,
      'GET',
      '/v1/projects/my-proj'
    );
    expect(restored.status).toBe('ACTIVE_HEALTHY');
  });

  it('serves the seeded organization and creates the projects it lists', async () => {
    const app = await createTestApp(
      [{ ref: 'evalshostedprojectxy', sql: 'create table notes (id int);' }],
      {
        organization: {
          organization: { slug: 'acme-labs', name: 'Acme Labs', plan: 'team' },
          projects: [
            { ref: 'evalshostedprojectxy', name: 'production' },
            { ref: 'acmestagingprojectxx', name: 'staging' },
          ],
        },
      }
    );

    const { data: orgs } = await request<Array<{ slug: string }>>(
      app,
      'GET',
      '/v1/organizations'
    );
    expect(orgs.map((org) => org.slug)).toEqual(['acme-labs']);

    const { data: org } = await request<{ name: string; plan: string }>(
      app,
      'GET',
      '/v1/organizations/acme-labs'
    );
    expect(org).toMatchObject({ name: 'Acme Labs', plan: 'team' });

    const { data: projects } = await request<
      Array<{ ref: string; name: string; organization_slug: string }>
    >(app, 'GET', '/v1/projects');
    expect(projects).toEqual([
      expect.objectContaining({
        ref: 'evalshostedprojectxy',
        name: 'production',
        organization_slug: 'acme-labs',
      }),
      expect.objectContaining({
        ref: 'acmestagingprojectxx',
        name: 'staging',
        organization_slug: 'acme-labs',
      }),
    ]);
  });

  it('keeps the default organization when no seed is given', async () => {
    const app = await createTestApp();
    const { status } = await request(
      app,
      'GET',
      '/v1/organizations/default-org'
    );
    expect(status).toBe(200);
  });
});

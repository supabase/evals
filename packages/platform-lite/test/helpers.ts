import { createPlatform } from '../src/app.js';
import type { OrganizationSeed } from '../src/organization-store.js';
import type { AppOptions, ProjectSeed } from '../src/types.js';
import type { Hono } from 'hono';

export async function createTestApp(
  projects?: ProjectSeed[],
  options?: Partial<AppOptions>
): Promise<Hono> {
  const platform = await createPlatform({
    projects: projects ?? [],
    accessToken: 'test-token',
    ...options,
  });
  return platform.app;
}

export async function request<T = unknown>(
  app: Hono,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: T }> {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: 'Bearer test-token',
      'Content-Type': 'application/json',
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }

  const res = await app.request(path, init);
  let data: T;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    data = (await res.json()) as T;
  } else {
    data = (await res.text()) as unknown as T;
  }

  return { status: res.status, data };
}

export const PRODUCTION = 'evalshostedprojectxy';
export const STAGING = 'acmestagingprojectxx';

export const DANA = '0199a3c0-0000-7000-8000-000000000001';
export const LEE = '0199a3c0-0000-7000-8000-000000000002';
export const MARCO = '0199a3c0-0000-7000-8000-000000000004';
export const KAI = '0199a3c0-0000-7000-8000-000000000006';

export function organizationSeed(
  overrides: Partial<OrganizationSeed> = {}
): OrganizationSeed {
  return {
    organization: { slug: 'acme-labs', name: 'Acme Labs', plan: 'team' },
    projects: [
      { ref: PRODUCTION, name: 'production' },
      { ref: STAGING, name: 'staging' },
    ],
    members: [
      member(DANA, 'dana', [orgWide('owner')]),
      member(LEE, 'lee', [orgWide('administrator')]),
      member(MARCO, 'marco', [orgWide('developer')]),
      member(KAI, 'kai', [
        { name: 'developer', scope: 'project', projects: [STAGING] },
      ]),
    ],
    invitations: [],
    ...overrides,
  };
}

type MemberSeed = NonNullable<OrganizationSeed['members']>[number];

export function member(
  user_id: string,
  username: string,
  roles: MemberSeed['roles']
): MemberSeed {
  return { user_id, username, email: `${username}@acme.test`, roles };
}

export function orgWide(
  name: 'owner' | 'administrator' | 'developer' | 'read-only'
) {
  return { name, scope: 'organization' as const, projects: [] };
}

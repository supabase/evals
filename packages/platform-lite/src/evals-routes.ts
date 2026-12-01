import { Hono } from 'hono';
import type { OrganizationStore, OrgState } from './organization-store.js';
import type { ProjectStore } from './project-store.js';

/**
 * Routes for scorers only; upstream has no equivalent. They sit outside
 * `management-api/`, so the advertised OpenAPI spec never lists them.
 */
export function createEvalsRoutes(
  store: ProjectStore,
  org: OrganizationStore
): Hono {
  const app = new Hono();

  // Upstream has no way to list pending invitations, so a scorer reads the
  // whole organization here.
  app.get('/_evals/org-state', (c) => {
    const state: OrgState = {
      organization: { ...org.organization },
      projects: [...store.values()].map(({ ref, name }) => ({ ref, name })),
      members: org.members(),
      invitations: org
        .invitations()
        .map(({ email, role, projects }) => ({ email, role, projects })),
    };
    return c.json(state);
  });

  return app;
}

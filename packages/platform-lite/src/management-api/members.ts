import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import {
  OrganizationError,
  type OrganizationStore,
  planAllowsMemberApi,
  planRoles,
  roleNameSchema,
} from '../organization-store.js';
import type { ProjectStore } from '../project-store.js';
import {
  createManagementApiRoutes,
  type ManagementApiRoutes,
} from './routes.js';

const DEFAULT_PAGE_SIZE = 20;

// Upstream's v2 error codes and the message each carries. A 409 from a plain
// Nest exception has no code of its own, so it falls back to `bad_request`.
const V2_ERRORS: Record<number, { code: string; message: string }> = {
  400: { code: 'bad_request', message: 'Bad Request' },
  402: { code: 'payment_required', message: 'Payment Required' },
  403: { code: 'forbidden', message: 'Forbidden' },
  404: { code: 'not_found', message: 'Not Found' },
  409: { code: 'bad_request', message: 'Bad Request' },
};

const projectRefsSchema = z
  .array(z.object({ ref: z.string() }))
  .min(1, 'projects must contain at least one project ref when provided')
  .optional();

const assignRoleSchema = z.object({
  data: z.object({
    type: z.literal('organization_member_role').optional(),
    attributes: z.object({
      role: roleNameSchema,
      projects: projectRefsSchema,
    }),
  }),
});

const emailSchema = z.email().toLowerCase().trim();

const createInvitationsSchema = z.object({
  data: z
    .array(
      z.object({
        type: z.literal('organization_invitation').optional(),
        attributes: z.object({
          email: emailSchema,
          role: roleNameSchema,
          projects: projectRefsSchema,
          require_sso: z.boolean().optional(),
        }),
      })
    )
    .min(1, 'Must have at least 1 invitation')
    .max(50, 'Must have at most 50 items'),
});

const deleteInvitationsSchema = z.object({
  data: z
    .array(
      z.object({
        type: z.literal('organization_invitation').optional(),
        attributes: z.object({ email: emailSchema }),
      })
    )
    .min(1, 'Must have at least 1 invitation')
    .max(100, 'Must have at most 100 items'),
});

const listMembersQuerySchema = z
  .object({
    'page[size]': z.coerce
      .number()
      .int()
      .min(1, 'page[size] must be greater or equal 1')
      .max(100, 'page[size] must be less or equal 100')
      .optional(),
    'page[after]': z.guid().optional(),
    'page[before]': z.guid().optional(),
    'filter[username]': z.string().optional(),
    'filter[primary_email]': z
      .email('filter[primary_email] must be a valid email')
      .optional(),
  })
  .refine(
    (query) => !(query['page[after]'] && query['page[before]']),
    'page[before] and page[after] cannot be specified at the same time'
  );

export function createMembersRoutes(
  store: ProjectStore,
  org: OrganizationStore
): ManagementApiRoutes {
  const routes = createManagementApiRoutes();
  const { slug: orgSlug, plan } = org.organization;

  const projectsOf = (refs: string[]) =>
    refs.map((ref) => ({ ref, name: store.get(ref)?.name ?? ref }));

  routes.get('/v1/organizations/:slug/members', (c) => {
    if (c.req.param('slug') !== orgSlug) {
      return c.json({ message: 'Organization not found' }, 404);
    }
    return c.json(
      org.members().map((member) => ({
        user_id: member.user_id,
        user_name: member.username,
        email: member.email,
        role_name: org.v1RoleName(member.user_id),
        mfa_enabled: false,
        avatar_url: null,
      }))
    );
  });

  routes.get('/v2/organizations/:slug/members', (c) => {
    const slug = c.req.param('slug');
    if (slug !== orgSlug) return orgNotFound(c);
    const query = listMembersQuerySchema.safeParse(c.req.query());
    if (!query.success) return validationFailed(c, query.error);

    const size = query.data['page[size]'] ?? DEFAULT_PAGE_SIZE;
    const after = query.data['page[after]'];
    const before = query.data['page[before]'];
    const username = query.data['filter[username]'];
    const email = query.data['filter[primary_email]'];

    const matching = org
      .members()
      .filter((m) => username === undefined || m.username === username)
      .filter((m) => email === undefined || m.email === email);
    const page = before
      ? matching.filter((m) => m.user_id < before).slice(-size)
      : matching.filter((m) => !after || m.user_id > after).slice(0, size);

    const data = page.map((member) => ({
      type: 'organization_member',
      id: member.user_id,
      attributes: {
        username: member.username,
        primary_email: member.email,
        mfa_enabled: false,
        is_sso_user: false,
        avatar_url: null,
        roles: member.roles.map((role) => ({
          name: role.name,
          scope: role.scope,
          projects: projectsOf(role.projects),
        })),
      },
    }));

    const filters = [
      ...(username !== undefined ? [`filter[username]=${username}`] : []),
      ...(email !== undefined ? [`filter[primary_email]=${email}`] : []),
    ];
    return c.json({
      links: paginationLinks(
        `/v2/organizations/${slug}/members`,
        { size, after, before },
        data,
        filters
      ),
      data,
    });
  });

  routes.get('/v2/organizations/:slug/roles', (c) => {
    if (c.req.param('slug') !== orgSlug) return orgNotFound(c);
    return c.json({
      data: planRoles(plan).map((name) => ({
        type: 'organization_role',
        attributes: { name },
      })),
    });
  });

  routes.patch('/v2/organizations/:slug/members/:user_id/roles', async (c) => {
    if (c.req.param('slug') !== orgSlug) return orgNotFound(c);
    const userId = z.guid().safeParse(c.req.param('user_id'));
    if (!userId.success) return validationFailed(c, userId.error);
    const body = assignRoleSchema.safeParse(await readJson(c));
    if (!body.success) return validationFailed(c, body.error);
    if (!planAllowsMemberApi(plan)) return planGate(c);
    if (!org.actorIsOwner()) {
      return missingPermissions(c, 'organization_admin_write');
    }

    const { role, projects } = body.data.data.attributes;
    return orgAction(c, () => {
      const assigned = org.assignRole(
        userId.data,
        role,
        projects?.map((project) => project.ref)
      );
      return c.json({
        data: {
          type: 'organization_member_role',
          attributes: {
            name: assigned.name,
            scope: assigned.scope,
            projects: projectsOf(assigned.projects),
          },
        },
      });
    });
  });

  routes.post('/v2/organizations/:slug/members/invitations', async (c) => {
    if (c.req.param('slug') !== orgSlug) return orgNotFound(c);
    const body = createInvitationsSchema.safeParse(await readJson(c));
    if (!body.success) return validationFailed(c, body.error);
    if (!planAllowsMemberApi(plan)) return planGate(c);
    if (!org.actorCanManageMembers()) {
      return missingPermissions(c, 'organization_members_write');
    }

    return orgAction(c, () => {
      const emails = org.createInvitations(
        body.data.data.map(({ attributes }) => ({
          ...attributes,
          projects: attributes.projects?.map((project) => project.ref),
        }))
      );
      return c.json({ data: emails.map(invitationResource) }, 201);
    });
  });

  routes.delete('/v2/organizations/:slug/members/invitations', async (c) => {
    if (c.req.param('slug') !== orgSlug) return orgNotFound(c);
    const body = deleteInvitationsSchema.safeParse(await readJson(c));
    if (!body.success) return validationFailed(c, body.error);
    if (!planAllowsMemberApi(plan)) return planGate(c);
    if (!org.actorCanManageMembers()) {
      return missingPermissions(c, 'organization_members_write');
    }

    return orgAction(c, () => {
      const emails = org.deleteInvitations(
        body.data.data.map(({ attributes }) => attributes.email)
      );
      return c.json({ data: emails.map(invitationResource) });
    });
  });

  // Registered after the invitations route, which shares its shape. Not
  // plan-gated upstream.
  routes.delete('/v2/organizations/:slug/members/:user_id', (c) => {
    if (c.req.param('slug') !== orgSlug) return orgNotFound(c);
    if (!org.actorIsOwner()) {
      return missingPermissions(c, 'organization_admin_write');
    }
    const userId = z.guid().safeParse(c.req.param('user_id'));
    if (!userId.success) return validationFailed(c, userId.error);

    return orgAction(c, () => {
      org.removeMember(userId.data);
      return c.body(null, 204);
    });
  });

  return routes;
}

function invitationResource(email: string) {
  return { type: 'organization_invitation', attributes: { email } };
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function v2Error(
  c: Context,
  status: ContentfulStatusCode,
  description: string,
  extra: { code?: string; missing_permissions?: string[] } = {}
) {
  const fallback = V2_ERRORS[status] ?? V2_ERRORS[400]!;
  return c.json(
    {
      error: {
        code: extra.code ?? fallback.code,
        message: fallback.message,
        description,
        ...(extra.missing_permissions && {
          missing_permissions: extra.missing_permissions,
        }),
      },
    },
    status
  );
}

function orgAction(c: Context, action: () => Response): Response {
  try {
    return action();
  } catch (err) {
    if (err instanceof OrganizationError) {
      return v2Error(c, err.status, err.message, { code: err.code });
    }
    throw err;
  }
}

function orgNotFound(c: Context) {
  return v2Error(c, 404, 'Organization not found');
}

// `api.members.invitations` and `api.members.roles` are enabled on Team and
// Enterprise only.
function planGate(c: Context) {
  return v2Error(
    c,
    402,
    'This feature requires the Team or Enterprise organization plan.'
  );
}

function missingPermissions(c: Context, permission: string) {
  return v2Error(c, 403, 'Missing required permissions', {
    missing_permissions: [permission],
  });
}

function validationFailed(c: Context, error: z.ZodError) {
  return c.json(
    {
      error: {
        code: 'validation_failed',
        message: 'Validation failed',
        issues: error.issues.map((issue) => ({
          message: issue.message,
          code: issue.code,
          description: `Validation for: ${issue.path.join('.')} failed with code: ${issue.code}.`,
          meta: { path: issue.path },
        })),
      },
    },
    400
  );
}

// Mirrors upstream's getCursorPaginationLinks.
function paginationLinks(
  url: string,
  query: { size: number; after?: string; before?: string },
  results: { id: string }[],
  filters: string[]
) {
  const pageParams = (cursor?: string, direction?: 'after' | 'before') => {
    const parts = [`page[size]=${query.size}`, ...filters];
    if (cursor && direction) parts.push(`page[${direction}]=${cursor}`);
    return `${url}?${parts.join('&')}`;
  };

  if (results.length === 0) {
    if (query.before) {
      return {
        first: pageParams(),
        prev: null,
        next: pageParams(query.before, 'after'),
      };
    }
    if (query.after) {
      return {
        first: pageParams(),
        prev: pageParams(query.after, 'before'),
        next: null,
      };
    }
    return { first: null, prev: null, next: null };
  }

  const withoutCursors = !(query.before || query.after);
  return {
    first: withoutCursors ? null : pageParams(),
    prev: withoutCursors ? null : pageParams(results[0]!.id, 'before'),
    next:
      !query.before && results.length < query.size
        ? null
        : pageParams(results.at(-1)!.id, 'after'),
  };
}

import { z } from 'zod';

export const organizationPlanSchema = z.enum([
  'free',
  'pro',
  'team',
  'enterprise',
]);
export type OrganizationPlan = z.infer<typeof organizationPlanSchema>;

export const roleNameSchema = z.enum([
  'owner',
  'administrator',
  'developer',
  'read-only',
  'no-access',
]);
export type RoleName = z.infer<typeof roleNameSchema>;

const roleAssignmentSchema = z.object({
  name: roleNameSchema,
  scope: z.enum(['organization', 'project']),
  projects: z.array(z.string()),
});
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

// Same shape as `GET /_evals/org-state` returns, so an eval can seed the
// organization from the file its scorer compares against.
export const organizationSeedSchema = z.object({
  organization: z.object({
    slug: z.string().min(1),
    name: z.string().min(1),
    plan: organizationPlanSchema,
  }),
  projects: z
    .array(z.object({ ref: z.string().min(1), name: z.string().min(1) }))
    .default([]),
  members: z
    .array(
      z.object({
        user_id: z.guid(),
        username: z.string(),
        email: z.string(),
        roles: z.array(roleAssignmentSchema).min(1),
      })
    )
    .default([]),
  invitations: z
    .array(
      z.object({
        email: z.string(),
        role: roleNameSchema,
        projects: z.array(z.string()),
        invited_at: z.iso.datetime().optional(),
      })
    )
    .default([]),
});
export type OrganizationSeed = z.input<typeof organizationSeedSchema>;

export type Organization = {
  slug: string;
  name: string;
  plan: OrganizationPlan;
};

export type Member = {
  user_id: string;
  username: string;
  email: string;
  roles: RoleAssignment[];
};

export type Invitation = {
  id: number;
  email: string;
  role: RoleName;
  projects: string[];
  invited_at: string;
};

export type OrgState = {
  organization: Organization;
  projects: { ref: string; name: string }[];
  members: Member[];
  invitations: Omit<Invitation, 'id' | 'invited_at'>[];
};

/** A refusal the routes turn into an HTTP error. */
export class OrganizationError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 500,
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

// Upstream keeps one org-level role per member. A member limited to projects
// holds the internal `None` role (`no-access`) at org level plus one role per
// base role, each listing its projects.
type StoredMember = {
  user_id: string;
  username: string;
  email: string;
  orgRole: RoleName;
  projectRoles: { name: RoleName; projects: string[] }[];
};

// The database names v1 reports as `role_name`.
const DB_ROLE_NAMES: Record<RoleName, string> = {
  owner: 'Owner',
  administrator: 'Administrator',
  developer: 'Developer',
  'read-only': 'Read-only',
  'no-access': 'None',
};

const ALL_ROLES = roleNameSchema.options;
const FREE_AND_PRO_ROLES: RoleName[] = ['owner', 'administrator', 'developer'];
const TEAM_PLANS: readonly OrganizationPlan[] = ['team', 'enterprise'];

/** `security.member_roles`: the roles an organization's plan allows. */
export function planRoles(plan: OrganizationPlan): RoleName[] {
  return TEAM_PLANS.includes(plan) ? [...ALL_ROLES] : FREE_AND_PRO_ROLES;
}

/** `api.members.invitations` and `api.members.roles`. */
export function planAllowsMemberApi(plan: OrganizationPlan): boolean {
  return TEAM_PLANS.includes(plan);
}

const DEFAULT_ORGANIZATION: Organization = {
  slug: 'default-org',
  name: 'Default Organization',
  plan: 'free',
};

export type OrganizationStore = ReturnType<typeof createOrganizationStore>;

/**
 * @param projectRefs Projects the platform serves, all of which belong to
 * this organization.
 */
export function createOrganizationStore(
  seed: OrganizationSeed | undefined,
  projectRefs: () => string[]
) {
  const parsed = seed ? organizationSeedSchema.parse(seed) : undefined;
  const organization: Organization = parsed
    ? { ...parsed.organization }
    : DEFAULT_ORGANIZATION;
  const seededProjects = new Map(
    (parsed?.projects ?? []).map((p) => [p.ref, p.name])
  );
  const members = new Map<string, StoredMember>();
  const invitations: Invitation[] = [];
  let nextInvitationId = 1;

  for (const member of parsed?.members ?? []) {
    members.set(member.user_id, fromAssignments(member));
  }
  const now = new Date().toISOString();
  for (const invite of parsed?.invitations ?? []) {
    invitations.push({
      id: nextInvitationId++,
      email: invite.email.trim().toLowerCase(),
      role: invite.role,
      projects: invite.projects,
      invited_at: invite.invited_at ?? now,
    });
  }

  // The token the platform is booted with belongs to the first org-wide Owner.
  const actorId = [...members.values()].find(
    (m) => m.orgRole === 'owner' && m.projectRoles.length === 0
  )?.user_id;

  function actor(): StoredMember | undefined {
    return actorId ? members.get(actorId) : undefined;
  }

  /** Whether the token's user is an org-wide holder of one of `roles`. */
  function actorHasOrgRole(roles: RoleName[]): boolean {
    const current = actor();
    return (
      current !== undefined &&
      current.projectRoles.length === 0 &&
      roles.includes(current.orgRole)
    );
  }

  function holdsOwner(member: StoredMember): boolean {
    return (
      member.orgRole === 'owner' ||
      member.projectRoles.some((role) => role.name === 'owner')
    );
  }

  // Upstream's `at_least_one_owner` trigger counts only the org-wide Owner
  // role; a project-scoped Owner gets a generated role name.
  function isLastOrgOwner(member: StoredMember): boolean {
    return (
      member.orgRole === 'owner' &&
      [...members.values()].filter((m) => m.orgRole === 'owner').length === 1
    );
  }

  function assertProjectsInOrganization(refs: string[]): void {
    const unique = new Set(refs);
    if (
      unique.size !== refs.length ||
      refs.some((ref) => !projectRefs().includes(ref))
    ) {
      throw new OrganizationError(
        400,
        'Failed to retrieve all scoped projects details'
      );
    }
  }

  function assertProjectRoleBase(role: RoleName): void {
    if (role === 'no-access') {
      throw new OrganizationError(
        400,
        'Project-scoped role cannot have `None` as the base role'
      );
    }
  }

  // `organization_admin_write`, which only Owners have.
  const actorIsOwner = () => actorHasOrgRole(['owner']);
  // `organization_members_write`, which Owners and Administrators have.
  const actorCanManageMembers = () =>
    actorHasOrgRole(['owner', 'administrator']);

  return {
    organization,
    seededProjects,
    actorId,
    actorIsOwner,
    actorCanManageMembers,

    members(): Member[] {
      return [...members.values()]
        .sort((a, b) => a.user_id.localeCompare(b.user_id))
        .map(toMember);
    },

    /** v1 reports one org-level role, and nothing for a project-scoped member. */
    v1RoleName(userId: string): string | undefined {
      const member = members.get(userId);
      if (!member || member.projectRoles.length > 0) return undefined;
      return DB_ROLE_NAMES[member.orgRole];
    },

    invitations(): Invitation[] {
      return invitations.map((invite) => ({ ...invite }));
    },

    /** Throws if a seeded role or invitation names a project outside `refs`. */
    assertSeedProjects(refs: string[]): void {
      const named = [
        ...[...members.values()].flatMap((member) =>
          member.projectRoles.flatMap((role) =>
            role.projects.map((ref) => ({ email: member.email, ref }))
          )
        ),
        ...invitations.flatMap((invite) =>
          invite.projects.map((ref) => ({ email: invite.email, ref }))
        ),
      ];
      const unknown = named.find(({ ref }) => !refs.includes(ref));
      if (unknown) {
        throw new Error(
          `organization seed: ${unknown.email} names project ${unknown.ref}, which is not one of the platform's projects`
        );
      }
    },

    /**
     * `PATCH /v2/organizations/{slug}/members/{user_id}/roles`. Returns the
     * role assignment that holds the change.
     */
    assignRole(
      userId: string,
      role: RoleName,
      projects: string[] | undefined
    ): RoleAssignment {
      const member = members.get(userId);
      if (!member) {
        throw new OrganizationError(
          404,
          "Failed to retrieve organization's member for the given id"
        );
      }
      if (!projects && role === 'owner' && !actorIsOwner()) {
        throw new OrganizationError(403, 'Forbidden resource');
      }
      if (holdsOwner(member) && !actorIsOwner()) {
        throw new OrganizationError(
          403,
          'Only an owner can change the role of another owner'
        );
      }

      if (!projects) {
        // Upstream's assign_role deletes every role the member holds first, so
        // the owner trigger fires even when the role is unchanged.
        if (isLastOrgOwner(member)) {
          throw new OrganizationError(500, 'Failed to update member');
        }
        member.orgRole = role;
        member.projectRoles = [];
        return { name: role, scope: 'organization', projects: [] };
      }

      assertProjectRoleBase(role);
      if (role === 'owner' && !actorIsOwner()) {
        throw new OrganizationError(403, 'Forbidden resource');
      }
      assertProjectsInOrganization(projects);
      if (isLastOrgOwner(member)) {
        throw new OrganizationError(400, 'Failed to assign default role');
      }

      const others = member.projectRoles
        .filter((existing) => existing.name !== role)
        .map((existing) => ({
          ...existing,
          projects: existing.projects.filter((ref) => !projects.includes(ref)),
        }))
        .filter((existing) => existing.projects.length > 0);

      if (member.projectRoles.length === 0) {
        // An org-wide role is replaced by `None` plus the project role.
        member.orgRole = 'no-access';
        member.projectRoles = [{ name: role, projects: [...projects] }];
      } else {
        // The same base role has its project list replaced; any other base
        // role gives up the projects the new assignment takes.
        member.projectRoles = [
          ...others,
          { name: role, projects: [...projects] },
        ];
      }
      return { name: role, scope: 'project', projects: [...projects] };
    },

    /** `DELETE /v2/organizations/{slug}/members/{user_id}`. */
    removeMember(userId: string): void {
      const member = members.get(userId);
      if (!member) {
        throw new OrganizationError(
          404,
          'Organization member not found',
          'not_found'
        );
      }
      if (isLastOrgOwner(member)) {
        throw new OrganizationError(
          400,
          'Cannot remove the last owner of the organization',
          'bad_request'
        );
      }
      if (holdsOwner(member)) {
        if (!actorIsOwner()) {
          throw new OrganizationError(
            403,
            'Only an owner can remove another owner'
          );
        }
      }
      // Removing the token's own user leaves the token with no access.
      members.delete(userId);
    },

    /** `POST /v2/organizations/{slug}/members/invitations`. Returns the invited emails. */
    createInvitations(
      requested: {
        email: string;
        role: RoleName;
        projects?: string[];
        require_sso?: boolean;
      }[]
    ): string[] {
      const allowed = planRoles(organization.plan);
      for (const item of requested) {
        if (!allowed.includes(item.role)) {
          throw new OrganizationError(
            403,
            `Role ${DB_ROLE_NAMES[item.role]} is not included in the organization plan`,
            'organization_role_not_entitled'
          );
        }
      }
      if (requested.some((item) => item.role === 'owner') && !actorIsOwner()) {
        throw new OrganizationError(
          403,
          'Only an owner can invite a new owner'
        );
      }
      if (!actorCanManageMembers()) {
        throw new OrganizationError(
          403,
          'Requesting user must have correct role to invite members'
        );
      }
      if (requested.some((item) => item.require_sso === true)) {
        throw new OrganizationError(
          400,
          'Cannot send SSO invitation. This organization does not have SSO configured.'
        );
      }

      // Later items for the same email win, as upstream keys invites by email.
      const byEmail = new Map(requested.map((item) => [item.email, item]));
      const emails = [...byEmail.keys()];

      const alreadyMembers = emails.filter((email) =>
        [...members.values()].some((m) => m.email.toLowerCase() === email)
      );
      if (alreadyMembers.length > 0) {
        throw new OrganizationError(
          409,
          `Users are already members of the organization: ${alreadyMembers.join(', ')}`
        );
      }
      // Any existing invitation conflicts, however old.
      const alreadyInvited = emails.filter((email) =>
        invitations.some((invite) => invite.email === email)
      );
      if (alreadyInvited.length > 0) {
        throw new OrganizationError(
          409,
          `Invitations already exist for the following emails: ${alreadyInvited.join(', ')}. Remove them from your request or delete the existing invitations to resend.`
        );
      }

      for (const item of byEmail.values()) {
        if (item.projects) {
          assertProjectRoleBase(item.role);
          assertProjectsInOrganization(item.projects);
        }
      }

      const invitedAt = new Date().toISOString();
      for (const item of byEmail.values()) {
        invitations.push({
          id: nextInvitationId++,
          email: item.email,
          role: item.role,
          projects: item.projects ? [...item.projects] : [],
          invited_at: invitedAt,
        });
      }
      return emails;
    },

    /** `DELETE /v2/organizations/{slug}/members/invitations`. Returns the deleted emails. */
    deleteInvitations(emails: string[]): string[] {
      if (!actorCanManageMembers()) {
        throw new OrganizationError(
          403,
          'Requesting user must have correct role to invite members'
        );
      }
      const found = invitations.filter((invite) =>
        emails.includes(invite.email)
      );
      const missing = emails.filter(
        (email) => !found.some((invite) => invite.email === email)
      );
      if (missing.length > 0) {
        throw new OrganizationError(
          404,
          `Invitation(s) not found: ${missing.join(', ')}`
        );
      }
      if (found.some((invite) => invite.role === 'owner') && !actorIsOwner()) {
        throw new OrganizationError(
          403,
          'Only an owner can revoke an invitation to the owner role'
        );
      }
      for (const invite of found) {
        invitations.splice(invitations.indexOf(invite), 1);
      }
      return found.map((invite) => invite.email);
    },
  };
}

function fromAssignments(member: {
  user_id: string;
  username: string;
  email: string;
  roles: RoleAssignment[];
}): StoredMember {
  const orgRoles = member.roles.filter((r) => r.scope === 'organization');
  const projectRoles = member.roles
    .filter((r) => r.scope === 'project')
    .map((r) => ({ name: r.name, projects: [...r.projects] }));
  const orgRole =
    orgRoles[0]?.name ?? (projectRoles.length > 0 ? 'no-access' : undefined);
  if (
    !orgRole ||
    orgRoles.length > 1 ||
    (projectRoles.length > 0 && orgRole !== 'no-access')
  ) {
    throw new Error(
      `organization seed: ${member.email} must hold one org-wide role, or only project-scoped roles`
    );
  }
  return {
    user_id: member.user_id,
    username: member.username,
    email: member.email,
    orgRole,
    projectRoles,
  };
}

function toMember(member: StoredMember): Member {
  // Upstream hides `None` from a member who holds project roles.
  const roles: RoleAssignment[] =
    member.projectRoles.length > 0
      ? member.projectRoles.map((role) => ({
          name: role.name,
          scope: 'project',
          projects: [...role.projects],
        }))
      : [{ name: member.orgRole, scope: 'organization', projects: [] }];
  return {
    user_id: member.user_id,
    username: member.username,
    email: member.email,
    roles,
  };
}

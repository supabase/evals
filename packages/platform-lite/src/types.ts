import type { components } from './management-api/types.js';

export type OrganizationPlan = NonNullable<
  components['schemas']['V1OrganizationSlugResponse']['plan']
>;

export type LogRow = {
  id?: string;
  ts: Date;
  source: string;
  level: string;
  message: string;
  metadata?: Record<string, unknown>;
};

export type EdgeFunctionSeed = {
  slug: string;
  name?: string;
  verify_jwt?: boolean;
  files: Array<{ name: string; content: string }>;
};

export type ProjectSeed = {
  ref?: string;
  name?: string;
  sql?: string;
  logs?: LogRow[];
  functions?: EdgeFunctionSeed[];
  pgvector?: boolean;
};

export type AppOptions = {
  organizationPlan?: OrganizationPlan;
  seedDir?: string;
  projects?: ProjectSeed[];
  accessToken?: string;
};

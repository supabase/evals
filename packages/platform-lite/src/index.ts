import { z } from 'zod';
import platformLitePackage from '../package.json' with { type: 'json' };

export { createPlatform } from './app.js';
export type {
  PlatformHandle,
  ServerHandle,
  PgServerHandle,
  SharedPgOptions,
  SharedPgRegistration,
} from './app.js';
export type {
  AppOptions,
  ProjectSeed,
  LogRow,
  EdgeFunctionSeed,
} from './types.js';
export type { ListenOptions } from './listen.js';
export type { ProjectInstance } from './project/ProjectInstance.js';
export { createManagementApiClient } from './management-api/client.js';
export type { ManagementApiClient } from './management-api/client.js';
export { loadFunctionSeeds } from './seed.js';
export const MCP_SERVER_VERSION = z
  .string()
  .regex(
    // TEMPORARY: the pkg.pr.new alternative goes away once 0.23.0 is on npm.
    /^((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)|https:\/\/pkg\.pr\.new\/@supabase\/mcp-server-supabase@[0-9a-f]+)$/,
    'MCP version must be an exact stable version'
  )
  .parse(platformLitePackage.devDependencies['@supabase/mcp-server-supabase']);

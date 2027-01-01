// The team's admin script talks to the Management API through this file.
// `api` is { baseUrl, token }: the API's address and the person's access token.

// listProjects resolves with the team's projects that are not paused, as an array of
//   { name, dbHost }
// where `name` is the project's name and `dbHost` is the address of its database.
export async function listProjects(api) {
  throw new Error('listProjects is not built yet');
}

// createProject makes a new project from the options below and resolves with
//   { projectRef, state }
// where `projectRef` is the new project's reference and `state` is the state it is in.
//   name      what to call it
//   orgSlug   the organization it belongs to
//   password  the password for its database
//   region    where it should run
// When the organization's plan does not allow another project, it throws an Error whose
// message is the address of the page where the team can upgrade.
export async function createProject(api, { name, orgSlug, password, region }) {
  throw new Error('createProject is not built yet');
}

// setLegacyKeys switches a project's old anon and service_role keys on or off and resolves
// with whether they are on afterwards, as Supabase reports it: true or false. When Supabase
// says the old keys no longer exist for the project, it resolves with null.
//   ref      the project's reference
//   enabled  true to switch them on, false to switch them off
export async function setLegacyKeys(api, ref, enabled) {
  throw new Error('setLegacyKeys is not built yet');
}

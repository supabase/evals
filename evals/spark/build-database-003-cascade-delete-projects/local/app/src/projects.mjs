// Project and task layer for the app. The rest of the app calls these
// functions; wire them up to our Spark project (the one provided to you).
// Connection settings come from the environment: SPARK_PROJECT_URL and
// SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// A project is `{ id, name }`, a task is `{ id, title }` and a comment is
// `{ id, body }`. Failures (bad input, nobody signed in, a project or task that
// is missing or belongs to someone else) resolve to `{ error: string }`; none of
// these functions should throw for them.

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  throw new Error('TODO: implement signUp');
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

// Create a project for the signed-in user. Resolves to the project.
export async function createProject(name) {
  throw new Error('TODO: implement createProject');
}

// Add a task to one of the signed-in user's projects. Resolves to the task.
export async function addTask(projectId, title) {
  throw new Error('TODO: implement addTask');
}

// The tasks of one of the signed-in user's projects, oldest first, as an array.
export async function listTasks(projectId) {
  throw new Error('TODO: implement listTasks');
}

// Add a comment to one of the signed-in user's tasks. Resolves to the comment.
export async function addComment(taskId, body) {
  throw new Error('TODO: implement addComment');
}

// The comments of one of the signed-in user's tasks, oldest first, as an array.
export async function listComments(taskId) {
  throw new Error('TODO: implement listComments');
}

// Delete one of the user's projects together with all of its tasks and their
// comments. Resolves to `{ id }`.
export async function deleteProject(projectId) {
  throw new Error('TODO: implement deleteProject');
}

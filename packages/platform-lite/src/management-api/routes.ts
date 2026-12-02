import { Hono, type Handler } from 'hono';

type Method = 'get' | 'post' | 'patch' | 'delete';

export type ManagementApiRoutes = {
  app: Hono;
} & Record<Method, (path: string, handler: Handler) => void>;

export function createManagementApiRoutes(): ManagementApiRoutes {
  const app = new Hono();

  function register(method: Method, path: string, handler: Handler) {
    app[method](path, handler);
  }

  return {
    app,
    get: (path, handler) => register('get', path, handler),
    post: (path, handler) => register('post', path, handler),
    patch: (path, handler) => register('patch', path, handler),
    delete: (path, handler) => register('delete', path, handler),
  };
}

import type { MiddlewareHandler } from 'hono';

export type RequestLogEntry = {
  at: string;
  method: string;
  /** Path and query string. */
  path: string;
  status: number;
  /** The Authorization header with all but the token's last 4 characters masked. */
  authorization: string | null;
};

export type RequestLog = {
  entries(): RequestLogEntry[];
  middleware: MiddlewareHandler;
};

export function createRequestLog(): RequestLog {
  const entries: RequestLogEntry[] = [];
  return {
    entries: () => entries.map((entry) => ({ ...entry })),
    middleware: async (c, next) => {
      const at = new Date().toISOString();
      const url = new URL(c.req.url);
      try {
        await next();
      } finally {
        entries.push({
          at,
          method: c.req.method,
          path: `${url.pathname}${url.search}`,
          status: c.res.status,
          authorization: maskAuthorization(c.req.header('Authorization')),
        });
      }
    },
  };
}

function maskAuthorization(header: string | undefined): string | null {
  if (header === undefined) return null;
  const [scheme, token] = header.includes(' ')
    ? [
        header.slice(0, header.indexOf(' ')),
        header.slice(header.indexOf(' ') + 1),
      ]
    : ['', header];
  const masked = token.length > 4 ? `…${token.slice(-4)}` : '…';
  return scheme ? `${scheme} ${masked}` : masked;
}

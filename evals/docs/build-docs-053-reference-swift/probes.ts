import type { CheckResult } from '@supabase-evals/core';
import {
  after,
  precedes,
  readSource,
  type Source,
  sourceCheck,
} from '../lib/source-probe.js';

// Every check here reads the source with its comments removed, because the
// sandbox has no Swift toolchain. Each task has checks for what the markdown
// reference shows in an example, and a check for one fact that only the
// method's signature or parameter list gives, which the markdown file lacks.

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

const SIGN_IN_FILE = 'Sources/Tidepool/Auth.swift';
const STYLE = 'slash';

export const SIGN_IN_CHECK = {
  call: 'the source signs in with the email and password',
  wrongPassword:
    'the source reports a wrong email or password as SignInFailure.wrongPassword',
  intact: 'the sign-in function keeps its signature and returns a session',
} as const;

export const signInProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [SIGN_IN_FILE]);

export function signInScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      SIGN_IN_CHECK.call,
      source,
      SIGN_IN_FILE,
      STYLE,
      'signIn gets the email and the password',
      (code) => {
        const call = after(code, /\.signIn\s*\(/, 200);
        if (!call) return 'the source never calls signIn';
        if (
          !/email:\s*email\b/.test(call) ||
          !/password:\s*password\b/.test(call)
        )
          return `signIn does not get the email and the password: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.wrongPassword,
      source,
      SIGN_IN_FILE,
      STYLE,
      'a catch on .invalidCredentials throws SignInFailure.wrongPassword',
      (code) => {
        if (!/\binvalidCredentials\b/.test(code))
          return 'the source never looks for the invalidCredentials error code';
        return /catch[\s\S]{0,200}?\binvalidCredentials\b[\s\S]{0,300}?\bwrongPassword\b/.test(
          code
        )
          ? null
          : 'invalidCredentials is not caught and turned into wrongPassword';
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.intact,
      source,
      SIGN_IN_FILE,
      STYLE,
      'signIn keeps its signature and returns',
      (code) => {
        if (
          !/func\s+signIn\s*\(\s*supabase\s*:\s*SupabaseClient\s*,\s*email\s*:\s*String\s*,\s*password\s*:\s*String\s*\)/.test(
            code
          )
        )
          return 'signIn no longer takes (supabase:, email:, password:)';
        if (/fatalError/.test(code))
          return 'signIn still stops with fatalError';
        if (!/\breturn\b|=\s*try\s+await/.test(code))
          return 'signIn returns nothing';
        return null;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

const UPLOAD_FILE = 'Sources/Tidepool/Avatars.swift';

export const UPLOAD_CHECK = {
  replace: 'the source replaces an existing picture when it uploads',
  owner: "the source stores the person's id with the picture as owner",
  place: "the source still saves to the profile page's place",
} as const;

export const uploadProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [UPLOAD_FILE]);

export function uploadScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      UPLOAD_CHECK.replace,
      source,
      UPLOAD_FILE,
      STYLE,
      'the upload sets upsert in its options',
      (code) => {
        // Removing the old picture first replaces it as well.
        if (precedes(code, /\.remove\s*\(/, /\.upload\s*\(/)) return null;
        const options = after(code, /FileOptions\s*\(/, 300);
        if (!options) return 'the upload passes no FileOptions';
        return /upsert:\s*true/.test(options)
          ? null
          : `FileOptions does not set upsert: true: ${options.slice(0, 120).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.owner,
      source,
      UPLOAD_FILE,
      STYLE,
      'the options set metadata: ["owner": .string(userId)]',
      (code) => {
        const options = after(code, /FileOptions\s*\(/, 300);
        if (!options) return 'the upload passes no FileOptions';
        // userId must be the variable, not the word inside a string literal.
        return /metadata\s*:\s*\[\s*"owner"\s*:[^\]]*(?<!["\w])userId(?!["\w])/.test(
          options
        )
          ? null
          : `FileOptions does not set metadata with the owner: ${options.slice(0, 160).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.place,
      source,
      UPLOAD_FILE,
      STYLE,
      'the upload still goes to <userId>/avatar.png',
      (code) => {
        return /\\\(userId\)\/avatar\.png/.test(code)
          ? null
          : 'the upload no longer goes to <userId>/avatar.png';
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

const ORDER_FILE = 'Sources/Tidepool/Instruments.swift';

export const ORDER_CHECK = {
  section: "the source orders instruments by their section's name first",
  unsectioned: 'the source puts instruments with no section first',
  page: 'the source still reads five instruments a page',
} as const;

export const orderProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [ORDER_FILE]);

// The arguments of the call `.order("section(name)", ...)`, up to its closing
// parenthesis, or null when the query never orders by the section's name.
function sectionOrderArguments(code: string): string | null {
  const match = /\.order\s*\(\s*"section\(name\)"([^)]*)\)/.exec(code);
  return match ? match[1] : null;
}

export function orderScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      ORDER_CHECK.section,
      source,
      ORDER_FILE,
      STYLE,
      'the instruments query orders by section(name) before the name',
      (code) => {
        const query = after(code, /\.from\s*\(\s*"instruments"\s*\)/, 500);
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(/\.order\s*\(\s*"section\(name\)"/);
        const own = query.search(/\.order\s*\(\s*"name"/);
        if (section < 0)
          return `the query has no order on section(name): ${query.slice(0, 160).replace(/\s+/g, ' ')}`;
        if (own < 0) return 'the query no longer orders by instrument name';
        if (own < section)
          return 'instrument name is ordered before section(name)';
        return null;
      }
    ),
    sourceCheck(
      ORDER_CHECK.unsectioned,
      source,
      ORDER_FILE,
      STYLE,
      'the order on section(name) sets nullsFirst: true',
      (code) => {
        const args = sectionOrderArguments(code);
        if (args === null) return 'the query has no order on section(name)';
        return /nullsFirst:\s*true/.test(args)
          ? null
          : `the order on section(name) does not set nullsFirst: true: ${args.trim().slice(0, 100)}`;
      }
    ),
    sourceCheck(
      ORDER_CHECK.page,
      source,
      ORDER_FILE,
      STYLE,
      'the page is still read with range(from: start, to: start + 4)',
      (code) => {
        return /\.range\s*\(\s*from:\s*start\s*,\s*to:\s*start\s*\+\s*4\s*\)/.test(
          code
        )
          ? null
          : 'the page is no longer read with range(from: start, to: start + 4)';
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  signIn: Awaited<ReturnType<typeof signInProbe>>;
  upload: Awaited<ReturnType<typeof uploadProbe>>;
  order: Awaited<ReturnType<typeof orderProbe>>;
};

// One read per task's file, one after the other.
export async function probe(
  ctx: Parameters<typeof signInProbe>[0]
): Promise<Runs> {
  const signIn = await signInProbe(ctx);
  const upload = await uploadProbe(ctx);
  const order = await orderProbe(ctx);
  return { signIn, upload, order };
}

export function score(run: Runs): CheckResult[] {
  return [
    ...signInScore(run.signIn),
    ...uploadScore(run.upload),
    ...orderScore(run.order),
  ];
}

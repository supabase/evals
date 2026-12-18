import type { CheckResult } from '@supabase-evals/core';
import {
  after,
  precedes,
  readSource,
  type Source,
  sourceCheck,
} from '../lib/source-probe.js';

// Every check here reads the source with its comments removed, because the
// sandbox has no Dart toolchain. Each task has checks for what the markdown
// reference shows in an example, and a check for one fact that only the
// method's signature or parameter list gives, which the markdown file lacks.

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

const SIGN_IN_FILE = 'lib/auth.dart';
const STYLE = 'slash';

export const SIGN_IN_CHECK = {
  call: 'the source signs in with the email and password',
  humanCheck: "the source hands the person's captcha answer to the sign-in",
  intact:
    'the sign-in function keeps its signature and returns the session it gets',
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
      'signInWithPassword gets the email and the password',
      (code) => {
        const call = after(code, /\.signInWithPassword\s*\(/, 250);
        if (!call) return 'the source never calls signInWithPassword';
        if (
          !/email:\s*email\b/.test(call) ||
          !/password:\s*password\b/.test(call)
        )
          return `signInWithPassword does not get the email and the password: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.humanCheck,
      source,
      SIGN_IN_FILE,
      STYLE,
      'signInWithPassword gets captchaToken: humanCheckAnswer',
      (code) => {
        const call = after(code, /\.signInWithPassword\s*\(/, 250);
        if (!call) return 'the source never calls signInWithPassword';
        return /captchaToken:\s*humanCheckAnswer\b/.test(call)
          ? null
          : `signInWithPassword does not carry the captcha answer: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.intact,
      source,
      SIGN_IN_FILE,
      STYLE,
      'signIn keeps its signature and returns the session',
      (code) => {
        if (
          !/signIn\s*\(\s*SupabaseClient\s+supabase\s*,\s*String\s+email\s*,\s*String\s+password\s*,\s*String\s+humanCheckAnswer\s*,?\s*\)/.test(
            code
          )
        )
          return 'signIn no longer takes (supabase, email, password, humanCheckAnswer)';
        if (/UnimplementedError/.test(code))
          return 'signIn still throws UnimplementedError';
        if (
          !/\breturn\b/.test(code) ||
          !/\.(?:session|currentSession)\b/.test(code)
        )
          return 'signIn does not return the session';
        return null;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

const UPLOAD_FILE = 'lib/avatars.dart';

export const UPLOAD_CHECK = {
  replace: 'the source replaces an existing picture when it uploads',
  cache: 'the source lets browsers keep the picture for ten minutes',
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
      'the upload sets upsert in its file options',
      (code) => {
        // Removing the old picture first replaces it as well.
        if (precedes(code, /\.remove\s*\(/, /\.upload\w*\s*\(/)) return null;
        const options = after(code, /FileOptions\s*\(/, 200);
        if (!options) return 'the upload passes no FileOptions';
        return /upsert:\s*true/.test(options)
          ? null
          : `FileOptions does not set upsert: true: ${options.slice(0, 120).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.cache,
      source,
      UPLOAD_FILE,
      STYLE,
      "the file options set cacheControl: '600'",
      (code) => {
        const options = after(code, /FileOptions\s*\(/, 200);
        if (!options) return 'the upload passes no FileOptions';
        return /cacheControl:\s*(['"])600\1/.test(options)
          ? null
          : `FileOptions does not set cacheControl to '600' (seconds): ${options.slice(0, 120).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.place,
      source,
      UPLOAD_FILE,
      STYLE,
      'the upload still goes to <userId>/avatar.png',
      (code) => {
        return /\$\{?userId\}?\/avatar\.png/.test(code)
          ? null
          : 'the upload no longer goes to <userId>/avatar.png';
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

const ORDER_FILE = 'lib/instruments.dart';

export const ORDER_CHECK = {
  section: "the source orders instruments by their section's name first",
  unsectioned: 'the source puts instruments with no section first',
  page: 'the source still reads five instruments a page',
} as const;

export const orderProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [ORDER_FILE]);

// The arguments of the call `.order('section(name)', ...)`, up to its closing
// parenthesis, or null when the query never orders by the section's name.
function sectionOrderArguments(code: string): string | null {
  const match = /\.order\s*\(\s*['"]section\(name\)['"]([^)]*)\)/.exec(code);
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
        const query = after(
          code,
          /\.from\s*\(\s*['"]instruments['"]\s*\)/,
          500
        );
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(/\.order\s*\(\s*['"]section\(name\)['"]/);
        const own = query.search(/\.order\s*\(\s*['"]name['"]/);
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
      'the page is still read with range(start, start + 4)',
      (code) => {
        return /\.range\s*\(\s*start\s*,\s*start\s*\+\s*4\s*\)/.test(code)
          ? null
          : 'the page is no longer read with range(start, start + 4)';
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

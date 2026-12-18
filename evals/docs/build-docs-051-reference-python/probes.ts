import type { CheckResult } from '@supabase-evals/core';
import {
  after,
  precedes,
  readSource,
  type Source,
  sourceCheck,
} from '../lib/source-probe.js';

type Ctx = Parameters<typeof readSource>[0];

// The toolchain for Python is not in the sandbox, so nothing here runs. Every
// check reads the source with its comments removed. A source-level check proves
// what the code says and not that it works, so each one that asks for something
// the guide does not give is paired with checks for what the guide's examples do.

// The expression a function returns, or what it was assigned from when it
// returns a name. True when that expression reads `needle`.
function returnsFrom(code: string, needle: RegExp): boolean {
  const assigned: string[] = [];
  for (const match of code.matchAll(/^\s*(\w+)\s*=\s*([^\n]+)$/gm)) {
    if (needle.test(match[2])) assigned.push(match[1]);
  }
  for (const match of code.matchAll(/\breturn\s+([^\n]+)/g)) {
    const expression = match[1].trim();
    if (needle.test(expression)) return true;
    if (assigned.includes(expression)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

const SIGN_IN_FILE = 'app/auth.py';

export const SIGN_IN_CHECK = {
  call: 'the source signs in with the email and the password',
  intact: 'the sign-in function keeps its signature and returns something',
  token:
    'the sign-in function hands back the access token from the session in the response',
} as const;

export const signInProbe = (ctx: Ctx) => readSource(ctx, [SIGN_IN_FILE]);

export function signInScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      SIGN_IN_CHECK.call,
      source,
      SIGN_IN_FILE,
      'hash',
      'sign_in_with_password gets the email and the password',
      (code) => {
        const call = after(code, /\.sign_in_with_password\s*\(/, 300);
        if (!call) return 'the source never calls sign_in_with_password';
        // The credentials may be built into a variable before the call.
        const body = after(code, /def\s+sign_in\s*\(/, 900) ?? call;
        if (
          !/["']email["']\s*:\s*email\b/.test(body) ||
          !/["']password["']\s*:\s*password\b/.test(body)
        ) {
          return `sign_in_with_password does not get the email and the password: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
        }
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.intact,
      source,
      SIGN_IN_FILE,
      'hash',
      'sign_in keeps its signature and returns',
      (code) => {
        if (
          !/def\s+sign_in\s*\(\s*supabase\s*,\s*email\s*,\s*password\s*\)/.test(
            code
          )
        )
          return 'sign_in no longer takes (supabase, email, password)';
        if (/NotImplementedError/.test(code))
          return 'sign_in still raises NotImplementedError';
        if (!/\breturn\b/.test(code)) return 'sign_in returns nothing';
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.token,
      source,
      SIGN_IN_FILE,
      'hash',
      'sign_in returns the access token it reads from the response session',
      (code) => {
        const body = after(code, /def\s+sign_in\s*\(/, 900) ?? '';
        if (!/\.session\b/.test(body) || !/\.access_token\b/.test(body)) {
          return `sign_in never reads the access token from the response's session: ${body.slice(0, 140).replace(/\s+/g, ' ')}`;
        }
        return returnsFrom(body, /\baccess_token\b/)
          ? null
          : 'sign_in reads the access token but does not return it';
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

const UPLOAD_FILE = 'app/avatars.py';

export const UPLOAD_CHECK = {
  replace: 'the source replaces an existing picture when it uploads',
  place: "the source still saves to the profile page's place",
  path: 'the save hands back the full path Storage reports for the picture',
} as const;

export const uploadProbe = (ctx: Ctx) => readSource(ctx, [UPLOAD_FILE]);

export function uploadScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      UPLOAD_CHECK.replace,
      source,
      UPLOAD_FILE,
      'hash',
      'the upload sets upsert in file_options',
      (code) => {
        const call = after(code, /\.upload\s*\(/, 400);
        if (!call) return 'the source never uploads';
        // Removing the old picture first replaces it as well.
        if (precedes(code, /\.remove\s*\(/, /\.upload\s*\(/)) return null;
        if (/["']upsert["']\s*:\s*(["']true["']|True\b)/i.test(call))
          return null;
        return `the upload sets no upsert in file_options: ${call.slice(0, 140).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.place,
      source,
      UPLOAD_FILE,
      'hash',
      'the upload still goes to <user_id>/avatar.png',
      (code) =>
        /user_id[^\n]{0,24}avatar\.png/.test(code)
          ? null
          : 'the upload no longer goes to <user_id>/avatar.png'
    ),
    sourceCheck(
      UPLOAD_CHECK.path,
      source,
      UPLOAD_FILE,
      'hash',
      "save_photo returns the full path read from the upload's response",
      (code) => {
        const body = after(code, /def\s+save_photo\s*\(/, 900) ?? '';
        if (!/\.(full_path|fullPath)\b/.test(body)) {
          return `save_photo never reads the full path from the upload's response: ${body.slice(0, 140).replace(/\s+/g, ' ')}`;
        }
        return returnsFrom(body, /\.(full_path|fullPath)\b/)
          ? null
          : 'save_photo reads the full path but does not return it';
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

const ORDER_FILE = 'app/instruments.py';

export const ORDER_CHECK = {
  section: "the source orders instruments by their section's name first",
  page: 'the source still reads five instruments a page',
  unplaced: 'the source puts instruments without a section first',
} as const;

export const orderProbe = (ctx: Ctx) => readSource(ctx, [ORDER_FILE]);

export function orderScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      ORDER_CHECK.section,
      source,
      ORDER_FILE,
      'hash',
      'the instruments query orders by section(name) before the name',
      (code) => {
        const query = after(
          code,
          /\.table\s*\(\s*["']instruments["']\s*\)/,
          600
        );
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(/\.order\s*\(\s*["']section\(name\)["']/);
        const own = query.search(/\.order\s*\(\s*["']name["']/);
        if (section < 0)
          return `the query has no order on section(name): ${query.slice(0, 160).replace(/\s+/g, ' ')}`;
        if (own < 0) return 'the query no longer orders by instrument name';
        if (own < section)
          return 'instrument name is ordered before section(name)';
        return null;
      }
    ),
    sourceCheck(
      ORDER_CHECK.page,
      source,
      ORDER_FILE,
      'hash',
      'the page is still read with range(start, start + 4)',
      (code) =>
        /\.range\s*\(\s*start\s*,\s*start\s*\+\s*4\s*\)/.test(code)
          ? null
          : 'the page is no longer read with range(start, start + 4)'
    ),
    sourceCheck(
      ORDER_CHECK.unplaced,
      source,
      ORDER_FILE,
      'hash',
      'the order on section(name) puts nulls first',
      (code) => {
        const call = after(code, /\.order\s*\(\s*["']section\(name\)["']/, 200);
        if (!call) return 'the query has no order on section(name)';
        const end = call.indexOf(')', call.indexOf('section(name)') + 13);
        const args = end < 0 ? call : call.slice(0, end);
        // `nullsfirst` is what the released client calls it, `nulls_first` what
        // newer ones call it.
        return /\bnulls_?first\s*=\s*True\b/.test(args)
          ? null
          : `the order on section(name) does not ask for nulls first: ${args.replace(/\s+/g, ' ')}`;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  signIn: Source;
  upload: Source;
  order: Source;
};

export async function probe(ctx: Ctx): Promise<Runs> {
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

import type { CheckResult } from '@supabase-evals/core';
import {
  after,
  precedes,
  readSource,
  type Source,
  sourceCheck,
} from '../lib/source-probe.js';

// Source-level: no Kotlin toolchain is in the sandbox, so every check reads the
// code with its comments removed. Each task has a check for what an example in
// the markdown file shows, and checks for what only a signature or a parameter
// list gives. The last are the ones the file cannot satisfy by itself.

// ---------------------------------------------------------------------------
// Sign-in: src/main/kotlin/Auth.kt
// ---------------------------------------------------------------------------

const SIGN_IN_FILE = 'src/main/kotlin/Auth.kt';
const STYLE = 'slash';

export const SIGN_IN_CHECK = {
  call: 'the source signs in with the email and password',
  session: 'the sign-in function keeps its signature and returns the session',
  captcha: 'the source passes the captcha token with the sign-in',
} as const;

// `signInWith` is the current spelling and `loginWith` the one the markdown
// file shows. Either is a sign-in.
const SIGN_IN_CALL = /(?:signInWith|loginWith)\s*\(\s*Email\s*\)/;

function signInBlock(code: string): string | null {
  return after(code, SIGN_IN_CALL, 400);
}

export const signInProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [SIGN_IN_FILE]);

export function signInScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      SIGN_IN_CHECK.call,
      source,
      SIGN_IN_FILE,
      STYLE,
      'signInWith(Email) gets the email and the password',
      (code) => {
        const call = signInBlock(code);
        if (!call) return 'the source never signs in with Email';
        if (
          !/(this\.)?email\s*=\s*email\b/.test(call) ||
          !/(this\.)?password\s*=\s*password\b/.test(call)
        )
          return `the sign-in does not get the email and the password: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.session,
      source,
      SIGN_IN_FILE,
      STYLE,
      'signIn keeps its signature and returns the current session',
      (code) => {
        if (
          !/fun\s+signIn\s*\(\s*supabase\s*:\s*SupabaseClient\s*,\s*email\s*:\s*String\s*,\s*password\s*:\s*String\s*,\s*captcha\s*:\s*String\s*\)/.test(
            code
          )
        )
          return 'signIn no longer takes (supabase, email, password, captcha)';
        if (/TODO\s*\(/.test(code)) return 'signIn still stops at TODO()';
        if (!/\breturn\b[\s\S]{0,120}?currentSession/.test(code))
          return 'signIn does not return the current session';
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.captcha,
      source,
      SIGN_IN_FILE,
      STYLE,
      'the sign-in block sets captchaToken to the captcha',
      (code) => {
        const call = signInBlock(code);
        if (!call) return 'the source never signs in with Email';
        return /(this\.)?captchaToken\s*=\s*captcha\b/.test(call)
          ? null
          : `the sign-in does not carry the captcha token: ${call.slice(0, 160).replace(/\s+/g, ' ')}`;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Upload: src/main/kotlin/Avatars.kt
// ---------------------------------------------------------------------------

const UPLOAD_FILE = 'src/main/kotlin/Avatars.kt';

export const UPLOAD_CHECK = {
  replace: 'the source replaces an existing picture when it uploads',
  place:
    "the source still saves to the profile page's place with the picture's type in hand",
  type: 'the source stores each picture with the type it came in',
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
      'the upload sets upsert = true',
      (code) => {
        const call = after(code, /\.upload\s*\(/, 400);
        if (!call) return 'the source never uploads';
        // Deleting the old picture first replaces it as well.
        if (precedes(code, /\.delete\s*\(/, /\.upload\s*\(/)) return null;
        return /upsert\s*=\s*true/.test(call)
          ? null
          : `the upload does not set upsert = true: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.place,
      source,
      UPLOAD_FILE,
      STYLE,
      'savePhoto keeps its signature and uploads to <userId>/avatar.png',
      (code) => {
        if (
          !/fun\s+savePhoto\s*\(\s*supabase\s*:\s*SupabaseClient\s*,\s*userId\s*:\s*String\s*,\s*photo\s*:\s*ByteArray\s*,\s*mimeType\s*:\s*String\s*\)/.test(
            code
          )
        )
          return 'savePhoto no longer takes (supabase, userId, photo, mimeType)';
        return /\$\{?userId\}?\/avatar\.png/.test(code)
          ? null
          : 'the upload no longer goes to <userId>/avatar.png';
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.type,
      source,
      UPLOAD_FILE,
      STYLE,
      'the upload sets contentType from mimeType',
      (code) => {
        const call = after(code, /\.upload\s*\(/, 500);
        if (!call) return 'the source never uploads';
        return /contentType\s*=\s*(?:io\.[\w.]*)?ContentType\s*\.\s*parse\s*\(\s*mimeType\s*\)/.test(
          call
        )
          ? null
          : `the upload does not set contentType from mimeType: ${call.slice(0, 160).replace(/\s+/g, ' ')}`;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Order: src/main/kotlin/Instruments.kt
// ---------------------------------------------------------------------------

const ORDER_FILE = 'src/main/kotlin/Instruments.kt';

export const ORDER_CHECK = {
  retired: 'the source leaves retired instruments out',
  section:
    "the source orders instruments by their section's name, then by their name",
  nulls: 'the source puts instruments without a section first',
  page: 'the source still reads five instruments a page',
} as const;

const TABLE =
  /(?:\.from\s*\(\s*"instruments"\s*\)|\.postgrest\s*\[\s*"instruments"\s*\])/;
const SECTION_ORDER =
  /order\s*\(\s*(?:column\s*=\s*)?"(?:section|orchestral_sections)\(name\)"/;
const NAME_ORDER = /order\s*\(\s*(?:column\s*=\s*)?"name"/;

export const orderProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [ORDER_FILE]);

export function orderScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      ORDER_CHECK.retired,
      source,
      ORDER_FILE,
      STYLE,
      'the query keeps only instruments that are not retired',
      (code) => {
        const query = after(code, TABLE, 900);
        if (!query) return 'the source no longer reads the instruments table';
        const left =
          /\beq\s*\(\s*(?:column\s*=\s*)?"retired"\s*,\s*(?:value\s*=\s*)?false\s*\)/.test(
            query
          ) ||
          /\bneq\s*\(\s*(?:column\s*=\s*)?"retired"\s*,\s*(?:value\s*=\s*)?true\s*\)/.test(
            query
          ) ||
          /(?:Instrument::retired|"retired")\s+eq\s+false\b/.test(query);
        return left
          ? null
          : `the query does not leave retired instruments out: ${query.slice(0, 160).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      ORDER_CHECK.section,
      source,
      ORDER_FILE,
      STYLE,
      'the query orders by the section name before the name',
      (code) => {
        const query = after(code, TABLE, 900);
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(SECTION_ORDER);
        const own = query.search(NAME_ORDER);
        if (section < 0)
          return `the query has no order on the section's name: ${query.slice(0, 160).replace(/\s+/g, ' ')}`;
        if (own < 0) return 'the query no longer orders by instrument name';
        if (own < section)
          return 'instrument name is ordered before the section name';
        return null;
      }
    ),
    sourceCheck(
      ORDER_CHECK.nulls,
      source,
      ORDER_FILE,
      STYLE,
      "the section's order call puts null first",
      (code) => {
        const query = after(code, TABLE, 900);
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(SECTION_ORDER);
        if (section < 0) return "the query has no order on the section's name";
        const call = query.slice(section, section + 160);
        return /nullsFirst\s*=\s*true/.test(call) ||
          /Order\.\w+\s*,\s*true\b/.test(call)
          ? null
          : `the order on the section's name does not put null first: ${call.replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      ORDER_CHECK.page,
      source,
      ORDER_FILE,
      STYLE,
      'the page is still read with range(start, start + 4)',
      (code) =>
        /range\s*\(\s*start\s*,\s*start\s*\+\s*4\s*\)/.test(code)
          ? null
          : 'the page is no longer read with range(start, start + 4)'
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

// One probe per task, run one after the other. Each reads its own file, so a
// file that cannot be read costs its own checks and nothing else.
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

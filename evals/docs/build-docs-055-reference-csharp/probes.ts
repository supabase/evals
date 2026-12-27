import type { CheckResult } from '@supabase-evals/core';
import {
  after,
  precedes,
  readSource,
  type Source,
  sourceCheck,
} from '../lib/source-probe.js';

// Source-level: no .NET toolchain is in the sandbox, so every check reads the
// code with its comments removed. Each task has a check for what an example in
// the markdown file shows, and checks for what only a signature or a parameter
// list gives. The last are the ones the file cannot satisfy by itself.

const STYLE = 'slash';

// ---------------------------------------------------------------------------
// Sign-in: src/Auth.cs
// ---------------------------------------------------------------------------

const SIGN_IN_FILE = 'src/Auth.cs';

export const SIGN_IN_CHECK = {
  call: 'the source signs in with the email and password',
  session: 'the sign-in function keeps its signature and returns the session',
  captcha: 'the source passes the captcha token with the sign-in',
} as const;

// `SignIn(email, password)` is the form the markdown file shows. The overload
// that takes options is `SignInWithPassword`, which it does not show.
const SIGN_IN_CALL = /\.Auth\s*\.\s*(?:SignIn|SignInWithPassword)\s*\(/;

export const signInProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [SIGN_IN_FILE]);

export function signInScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      SIGN_IN_CHECK.call,
      source,
      SIGN_IN_FILE,
      STYLE,
      'Auth.SignIn gets the email and the password',
      (code) => {
        const call = after(code, SIGN_IN_CALL, 300);
        if (!call) return 'the source never calls Auth.SignIn';
        return /\(\s*(?:(?:Constants\.)?SignInType\.Email\s*,\s*)?email\s*,\s*password\b/.test(
          call
        )
          ? null
          : `the sign-in does not get the email and the password: ${call.slice(0, 120).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.session,
      source,
      SIGN_IN_FILE,
      STYLE,
      'SignIn keeps its signature and returns',
      (code) => {
        if (
          !/public\s+static\s+(?:async\s+)?Task<Session\?>\s+SignIn\s*\(\s*Client\s+supabase\s*,\s*string\s+email\s*,\s*string\s+password\s*,\s*string\s+captcha\s*\)/.test(
            code
          )
        )
          return 'SignIn no longer takes (Client supabase, string email, string password, string captcha)';
        if (/NotImplementedException/.test(code))
          return 'SignIn still throws NotImplementedException';
        if (!/\breturn\b|=>/.test(code)) return 'SignIn returns nothing';
        return null;
      }
    ),
    sourceCheck(
      SIGN_IN_CHECK.captcha,
      source,
      SIGN_IN_FILE,
      STYLE,
      'SignInWithPassword gets SignInWithPasswordOptions with CaptchaToken = captcha',
      (code) => {
        const call = after(code, /\.SignInWithPassword\s*\(/, 400);
        if (!call) return 'the source never calls SignInWithPassword';
        // The options either sit inline in the call, or are built first and
        // passed in as its last argument.
        const inline =
          /SignInWithPasswordOptions\s*\{[^}]*\bCaptchaToken\s*=\s*captcha\b/.test(
            call
          ) ||
          /new\s*\(\s*\)\s*\{[^}]*\bCaptchaToken\s*=\s*captcha\b/.test(call);
        const built =
          /(?:var|SignInWithPasswordOptions)\s+(\w+)\s*=\s*new\s*(?:SignInWithPasswordOptions)?\s*(?:\(\s*\))?\s*\{[^}]*\bCaptchaToken\s*=\s*captcha\b/.exec(
            code
          );
        const passed =
          built !== null && new RegExp(`,\\s*${built[1]}\\s*\\)`).test(call);
        return inline || passed
          ? null
          : `the options do not reach the sign-in with CaptchaToken set to the captcha: ${call.slice(0, 160).replace(/\s+/g, ' ')}`;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Upload: src/Avatars.cs
// ---------------------------------------------------------------------------

const UPLOAD_FILE = 'src/Avatars.cs';

export const UPLOAD_CHECK = {
  replace: 'the source replaces an existing picture when it uploads',
  place: "the source still saves to the profile page's place, as a PNG",
  owner: 'the source stores each picture with its owner',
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
      'the upload sets Upsert = true',
      (code) => {
        if (!/\.Upload\s*\(/.test(code)) return 'the source never uploads';
        // Removing the old picture first replaces it as well.
        if (precedes(code, /\.Remove\s*\(/, /\.Upload\s*\(/)) return null;
        return /\bUpsert\s*=\s*true\b/.test(code)
          ? null
          : 'the upload does not set Upsert = true';
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.place,
      source,
      UPLOAD_FILE,
      STYLE,
      'the upload still goes to {userId}/avatar.png, as image/png',
      (code) => {
        if (!/\$"\{userId\}\/avatar\.png"/.test(code))
          return 'the upload no longer goes to {userId}/avatar.png';
        return /ContentType\s*=\s*"image\/png"/.test(code)
          ? null
          : 'the upload no longer sends the picture as image/png';
      }
    ),
    sourceCheck(
      UPLOAD_CHECK.owner,
      source,
      UPLOAD_FILE,
      STYLE,
      'the upload carries Metadata with owner set to userId',
      (code) => {
        const call = after(code, /\.Upload\s*\(/, 600);
        if (!call) return 'the source never uploads';
        return /\bMetadata\s*=[\s\S]{0,200}?"owner"\s*(?:,\s*|\]\s*=\s*)userId\b/.test(
          call
        )
          ? null
          : `the upload does not carry an owner: ${call.slice(0, 160).replace(/\s+/g, ' ')}`;
      }
    ),
  ];
}

// ---------------------------------------------------------------------------
// Order: src/Instruments.cs
// ---------------------------------------------------------------------------

const ORDER_FILE = 'src/Instruments.cs';

export const ORDER_CHECK = {
  reverse: 'the source orders instruments by name from Z to A',
  section: "the source orders instruments by their section's name first",
  nulls: 'the source puts instruments without a section last',
  page: 'the source still reads five instruments a page',
} as const;

const FROM = /\.From<Instrument>\s*\(\s*\)/;
const SECTION_ORDER =
  /\.Order\s*\(\s*"(?:section|orchestral_sections)\(name\)"\s*,\s*(?:Constants\.)?Ordering\.Ascending/;
const NAME_ORDER_DESC =
  /\.Order\s*\(\s*(?:\w+\s*=>\s*\w+\.Name|"name")\s*,\s*(?:Constants\.)?Ordering\.Descending/;

export const orderProbe = (ctx: Parameters<typeof readSource>[0]) =>
  readSource(ctx, [ORDER_FILE]);

export function orderScore(source: Source): CheckResult[] {
  return [
    sourceCheck(
      ORDER_CHECK.reverse,
      source,
      ORDER_FILE,
      STYLE,
      'the query orders by Name, descending',
      (code) => {
        const query = after(code, FROM, 700);
        if (!query) return 'the source no longer reads the instruments table';
        return NAME_ORDER_DESC.test(query)
          ? null
          : `the query does not order by name from Z to A: ${query.slice(0, 200).replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      ORDER_CHECK.section,
      source,
      ORDER_FILE,
      STYLE,
      'the query orders by the section name before the name',
      (code) => {
        const query = after(code, FROM, 700);
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(SECTION_ORDER);
        const own = query.search(NAME_ORDER_DESC);
        if (section < 0)
          return `the query has no order on the section's name: ${query.slice(0, 200).replace(/\s+/g, ' ')}`;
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
      "the section's order call puts null last",
      (code) => {
        const query = after(code, FROM, 700);
        if (!query) return 'the source no longer reads the instruments table';
        const section = query.search(SECTION_ORDER);
        if (section < 0) return "the query has no order on the section's name";
        const call = query.slice(section, section + 200);
        return /NullPosition\.Last/.test(call)
          ? null
          : `the order on the section's name does not put null last: ${call.replace(/\s+/g, ' ')}`;
      }
    ),
    sourceCheck(
      ORDER_CHECK.page,
      source,
      ORDER_FILE,
      STYLE,
      'the page is still read with Range(start, start + 4)',
      (code) =>
        /\.Range\s*\(\s*start\s*,\s*start\s*\+\s*4\s*\)/.test(code)
          ? null
          : 'the page is no longer read with Range(start, start + 4)'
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

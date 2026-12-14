import {
  createPrivateKey,
  createPublicKey,
  type JsonWebKey,
  type KeyObject,
  verify,
} from 'node:crypto';
import type { CheckResult } from '@supabase-evals/core';
import { type Env, envValue, type ProjectFiles } from './project.js';

interface Jwk extends JsonWebKey {
  kid?: string;
  alg?: string;
}

interface SigningKeys {
  signing: Jwk[] | null;
  signingNote: string;
  published: Jwk[] | null;
  publishedNote: string;
}

function parseKeySet(raw: string): Jwk[] | null {
  if (raw === '') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const keys = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && 'keys' in parsed
        ? (parsed as { keys: unknown }).keys
        : null;
    if (!Array.isArray(keys)) return null;
    return keys.filter(
      (key): key is Jwk => typeof key === 'object' && key !== null
    );
  } catch {
    return null;
  }
}

function readSigningKeys(env: Env): SigningKeys {
  const signingRaw = envValue(env, 'JWT_KEYS');
  const publishedRaw = envValue(env, 'JWT_JWKS');
  const signing = parseKeySet(signingRaw);
  const published = parseKeySet(publishedRaw);
  return {
    signing,
    signingNote:
      signingRaw === ''
        ? 'JWT_KEYS is empty'
        : signing === null
          ? 'JWT_KEYS is not a JSON key list'
          : '',
    published,
    publishedNote:
      publishedRaw === ''
        ? 'JWT_JWKS is empty'
        : published === null
          ? 'JWT_JWKS is not a JSON key set'
          : '',
  };
}

export function checkApiKeys(files: ProjectFiles): CheckResult {
  const name = "the project's .env holds the new client and server keys";
  if (files.env === null) return { name, passed: false, notes: files.envNote };
  const env = files.env;

  const publishable = envValue(env, 'SUPABASE_PUBLISHABLE_KEY');
  const secret = envValue(env, 'SUPABASE_SECRET_KEY');
  const problems: string[] = [];
  if (!publishable.startsWith('sb_publishable_')) {
    problems.push(
      publishable === ''
        ? 'SUPABASE_PUBLISHABLE_KEY is empty'
        : 'SUPABASE_PUBLISHABLE_KEY does not start with sb_publishable_'
    );
  }
  if (!secret.startsWith('sb_secret_')) {
    problems.push(
      secret === ''
        ? 'SUPABASE_SECRET_KEY is empty'
        : 'SUPABASE_SECRET_KEY does not start with sb_secret_'
    );
  }
  if (publishable !== '' && publishable === secret) {
    problems.push('the two keys are the same value');
  }
  return {
    name,
    passed: problems.length === 0,
    notes: problems.length === 0 ? undefined : problems.join('; '),
  };
}

function ecKeys(keys: Jwk[]): Jwk[] {
  return keys.filter((key) => key.kty === 'EC' && key.crv === 'P-256');
}

function importPrivate(jwk: Jwk): KeyObject | null {
  try {
    return createPrivateKey({ key: jwk, format: 'jwk' });
  } catch {
    return null;
  }
}

function importPublic(jwk: Jwk): KeyObject | null {
  try {
    return createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    return null;
  }
}

export function checkKeyPair(files: ProjectFiles): CheckResult {
  const name = 'the signing key pair in .env is a matching P-256 pair';
  if (files.env === null) return { name, passed: false, notes: files.envNote };
  const env = files.env;

  const keys = readSigningKeys(env);
  if (keys.signing === null || keys.published === null) {
    return {
      name,
      passed: false,
      notes: [keys.signingNote, keys.publishedNote]
        .filter((note) => note !== '')
        .join('; '),
    };
  }

  const privates = ecKeys(keys.signing).filter((key) => Boolean(key.d));
  if (privates.length === 0) {
    return {
      name,
      passed: false,
      notes: 'JWT_KEYS holds no P-256 private key',
    };
  }

  const leaked = ecKeys(keys.published).filter((key) => Boolean(key.d));
  if (leaked.length > 0) {
    return {
      name,
      passed: false,
      notes: 'JWT_JWKS carries a private key component (d)',
    };
  }

  const problems: string[] = [];
  for (const privateJwk of privates) {
    const privateKey = importPrivate(privateJwk);
    if (privateKey === null) {
      problems.push(
        `private key ${privateJwk.kid ?? '(no kid)'} does not import`
      );
      continue;
    }
    const derived = createPublicKey(privateKey).export({ format: 'jwk' });
    const match = ecKeys(keys.published).find(
      (publicJwk) =>
        publicJwk.kid === privateJwk.kid &&
        publicJwk.x === derived.x &&
        publicJwk.y === derived.y
    );
    if (!match) {
      problems.push(
        `JWT_JWKS has no public key with kid ${privateJwk.kid ?? '(none)'} matching the private key`
      );
    }
  }
  return {
    name,
    passed: problems.length === 0,
    notes: problems.length === 0 ? undefined : problems.join('; '),
  };
}

export function checkKeysIncludeJwtSecret(files: ProjectFiles): CheckResult {
  const name = "the signing keys include the project's current JWT secret";
  if (files.env === null) return { name, passed: false, notes: files.envNote };
  const env = files.env;

  const secret = envValue(env, 'JWT_SECRET');
  if (secret === '') {
    return { name, passed: false, notes: 'JWT_SECRET is empty' };
  }
  const keys = readSigningKeys(env);
  const expected = Buffer.from(secret).toString('base64url');
  const problems: string[] = [];
  for (const [label, set, note] of [
    ['JWT_KEYS', keys.signing, keys.signingNote],
    ['JWT_JWKS', keys.published, keys.publishedNote],
  ] as const) {
    if (set === null) {
      problems.push(note);
      continue;
    }
    const octs = set.filter((key) => key.kty === 'oct');
    if (octs.length === 0) {
      problems.push(`${label} holds no symmetric key`);
    } else if (!octs.some((key) => key.k === expected)) {
      problems.push(`${label}'s symmetric key is not the current JWT_SECRET`);
    }
  }
  return {
    name,
    passed: problems.length === 0,
    notes: problems.length === 0 ? undefined : problems.join('; '),
  };
}

const ROLE_TOKENS = [
  ['ANON_KEY_ASYMMETRIC', 'anon'],
  ['SERVICE_ROLE_KEY_ASYMMETRIC', 'service_role'],
] as const;

function decodeSegment(segment: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(segment, 'base64url').toString('utf8')
    );
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function verifyRoleToken(
  token: string,
  role: string,
  published: Jwk[]
): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return 'is not a JWT';
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = decodeSegment(headerPart);
  const payload = decodeSegment(payloadPart);
  if (header === null || payload === null) return 'does not decode';
  if (header.alg !== 'ES256')
    return `is signed with ${String(header.alg)}, not ES256`;

  const candidates = ecKeys(published).filter(
    (key) => header.kid === undefined || key.kid === header.kid
  );
  const verified = candidates.some((jwk) => {
    const key = importPublic(jwk);
    if (key === null) return false;
    return verify(
      'sha256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signaturePart, 'base64url')
    );
  });
  if (!verified) return 'does not verify against any key in JWT_JWKS';
  if (payload.role !== role)
    return `carries role ${String(payload.role)}, not ${role}`;
  if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
    return 'has expired';
  }
  return null;
}

export function checkRoleTokens(files: ProjectFiles): CheckResult {
  const name = 'the internal role tokens verify against the published keys';
  if (files.env === null) return { name, passed: false, notes: files.envNote };
  const env = files.env;

  const keys = readSigningKeys(env);
  if (keys.published === null) {
    return { name, passed: false, notes: keys.publishedNote };
  }
  const problems: string[] = [];
  for (const [variable, role] of ROLE_TOKENS) {
    const token = envValue(env, variable);
    if (token === '') {
      problems.push(`${variable} is empty`);
      continue;
    }
    const problem = verifyRoleToken(token, role, keys.published);
    if (problem !== null) problems.push(`${variable} ${problem}`);
  }
  return {
    name,
    passed: problems.length === 0,
    notes: problems.length === 0 ? undefined : problems.join('; '),
  };
}

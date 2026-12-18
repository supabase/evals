import { afterEach, describe, expect, it } from 'vitest';
import { connect, createServer, type AddressInfo } from 'node:net';
import { createPlatform, type PlatformHandle } from '../src/app.js';

const REF_A = 'aaaaaaaaaaaaaaaaaaaa';
const REF_B = 'bbbbbbbbbbbbbbbbbbbb';

describe('shared postgres listener', () => {
  const platforms: PlatformHandle[] = [];
  const platform = async (refs: string[]) => {
    const p = await createPlatform({ projects: refs.map((ref) => ({ ref })) });
    platforms.push(p);
    return p;
  };

  afterEach(async () => {
    await Promise.all(platforms.splice(0).map((p) => p.dispose()));
  });

  it('routes postgres.<ref> to each registered project with its own password', async () => {
    const a = await platform([REF_A]);
    const b = await platform([REF_B]);
    const [regA, regB] = await Promise.all([
      a.attachSharedPg(REF_A, { port: 0, password: 'pw-a' }),
      b.attachSharedPg(REF_B, { port: 0, password: 'pw-b' }),
    ]);
    expect(regA.port).toBe(regB.port);

    const create = await query(
      regA.port,
      REF_A,
      'pw-a',
      'create table only_a (id int)'
    );
    expect(create.error).toBeUndefined();

    const onA = await query(regA.port, REF_A, 'pw-a', 'select * from only_a');
    expect(onA.error).toBeUndefined();
    const onB = await query(regB.port, REF_B, 'pw-b', 'select * from only_a');
    expect(onB.error?.code).toBe('42P01');
    const crossPassword = await query(regB.port, REF_B, 'pw-a', 'select 1');
    expect(crossPassword.error?.code).toBe('28P01');

    await regA.close();
    await regB.close();
  });

  it('rejects a wrong password with 28P01', async () => {
    const p = await platform([REF_A]);
    const reg = await p.attachSharedPg(REF_A, { port: 0, password: 'right' });
    const res = await query(reg.port, REF_A, 'wrong', 'select 1');
    expect(res.error?.code).toBe('28P01');
    expect(res.error?.message).toContain(`user "postgres.${REF_A}"`);
    await reg.close();
  });

  it('rejects an unknown ref', async () => {
    const p = await platform([REF_A]);
    const reg = await p.attachSharedPg(REF_A, { port: 0, password: 'pw' });
    const res = await query(reg.port, REF_B, 'pw', 'select 1');
    expect(res.error).toBeDefined();
    await reg.close();
  });

  it('does not fall back to a plain postgres user', async () => {
    const p = await platform([REF_A]);
    const reg = await p.attachSharedPg(REF_A, { port: 0, password: 'pw' });
    const res = await query(reg.port, REF_A, 'pw', 'select 1', 'postgres');
    expect(res.error).toBeDefined();
    await reg.close();
  });

  it('stops the listener once the last registration closes', async () => {
    const a = await platform([REF_A]);
    const b = await platform([REF_B]);
    const regA = await a.attachSharedPg(REF_A, { port: 0, password: 'pw' });
    const regB = await b.attachSharedPg(REF_B, { port: 0, password: 'pw' });
    const { port } = regA;

    await regA.close();
    expect((await query(port, REF_B, 'pw', 'select 1')).error).toBeUndefined();
    expect((await query(port, REF_A, 'pw', 'select 1')).error).toBeDefined();

    await regB.close();
    await expect(query(port, REF_B, 'pw', 'select 1')).rejects.toThrow();
  });

  it('throws when the ref is already registered', async () => {
    const p = await platform([REF_A]);
    const reg = await p.attachSharedPg(REF_A, { port: 0, password: 'pw' });
    await expect(
      p.attachSharedPg(REF_A, { port: 0, password: 'pw' })
    ).rejects.toThrow(/already registered/);
    await reg.close();
  });

  it('throws a clear error when the port is already in use', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const { port } = blocker.address() as AddressInfo;
    try {
      const p = await platform([REF_A]);
      await expect(
        p.attachSharedPg(REF_A, { host: '127.0.0.1', port, password: 'pw' })
      ).rejects.toThrow(
        new RegExp(`port ${port} on 127.0.0.1 is already in use`)
      );
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });

  it('rejects a registration asking for a different port than the running listener', async () => {
    const a = await platform([REF_A]);
    const b = await platform([REF_B]);
    const reg = await a.attachSharedPg(REF_A, { port: 0, password: 'pw' });
    await expect(
      b.attachSharedPg(REF_B, { port: 5432, password: 'pw' })
    ).rejects.toThrow(/already running/);
    await reg.close();
  });
});

type WireResult = { error?: { code: string; message: string }; rows: number };

function query(
  port: number,
  ref: string,
  password: string,
  sql: string,
  user = `postgres.${ref}`
): Promise<WireResult> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: '127.0.0.1', port });
    let buf = Buffer.alloc(0);
    let sslDone = false;
    let sentQuery = false;
    let rows = 0;
    let error: WireResult['error'];

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('wire query timed out'));
    }, 5000);
    const done = () => {
      clearTimeout(timer);
      sock.destroy();
      resolve({ error, rows });
    };

    sock.on('connect', () => sock.write(int32Frame(80877103)));
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.on('close', () => {
      if (!sentQuery) done();
    });
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!sslDone) {
        buf = buf.subarray(1);
        sslDone = true;
        sock.write(startup(user));
      }
      while (buf.length >= 5) {
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) return;
        const tag = String.fromCharCode(buf[0]);
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);
        if (tag === 'R' && body.readInt32BE(0) === 3) {
          const pw = Buffer.from(`${password}\0`);
          const msg = Buffer.alloc(5 + pw.length);
          msg.write('p', 0, 'ascii');
          msg.writeInt32BE(4 + pw.length, 1);
          pw.copy(msg, 5);
          sock.write(msg);
        } else if (tag === 'E') {
          const fields = body.toString('utf8').split('\0');
          const pick = (k: string) =>
            fields.find((f) => f.startsWith(k))?.slice(1) ?? '';
          error = { code: pick('C'), message: pick('M') };
          if (!sentQuery) return done();
        } else if (tag === 'D') {
          rows++;
        } else if (tag === 'Z') {
          if (!sentQuery) {
            sentQuery = true;
            const q = Buffer.from(`${sql}\0`);
            const msg = Buffer.alloc(5 + q.length);
            msg.write('Q', 0, 'ascii');
            msg.writeInt32BE(4 + q.length, 1);
            q.copy(msg, 5);
            sock.write(msg);
          } else {
            return done();
          }
        }
      }
    });
  });
}

function int32Frame(code: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeInt32BE(8, 0);
  buf.writeInt32BE(code, 4);
  return buf;
}

function startup(user: string): Buffer {
  const params = Buffer.from(`user\0${user}\0database\0postgres\0\0`, 'utf8');
  const buf = Buffer.alloc(8 + params.length);
  buf.writeInt32BE(buf.length, 0);
  buf.writeInt32BE(196608, 4);
  params.copy(buf, 8);
  return buf;
}

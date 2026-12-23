import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFor, mergeRoles, today } from '../src/assignment.js';
import { seal, unseal } from '../src/session.js';
import { discord, verifyDiscordRequest } from '../src/discord.js';
import { addToSharedDrives } from '../src/google.js';
import { buildSql, splitName } from '../scripts/migrate-from-sheets.js';

const project = (o) => ({ _id: o.name, deleted_at: null, end_date: null, ...o });
const sd = (p, o = {}) => ({ deleted_at: null, position: null, is_head: false, is_board: false, department: { name: 'ทั่วไป', deleted_at: null, project: p }, ...o });

test('planFor: roles, core role, tags, ended projects', () => {
  const live = project({ name: 'TCOS 4', discord_role_id: 'r4', discord_core_role_id: 'core' });
  const old = project({ name: 'TCOS 3', discord_role_id: 'r3', discord_core_role_id: 'core', end_date: '2020-01-01' });
  const gone = project({ name: 'X', discord_role_id: 'rx', deleted_at: '2025-01-01' });
  const plan = planFor(
    {
      nickname: 'Moss',
      staff_dept: [sd(live, { position: 'Rawtag', is_head: true }), sd(live, { position: 'Rawtag' }), sd(old, { position: 'Old' }), sd(gone), sd(live, { deleted_at: 'x', position: 'Left' })],
    },
    '2026-12-07'
  );
  assert.deepEqual(plan.roleIds.sort(), ['core', 'r3', 'r4']); // alumni keep TCOS 3 role
  assert.equal(plan.nickname, 'Moss #Rawtag'); // deduped; ended/left rows add no tag
  assert.deepEqual(plan.activeProjects.map((p) => p.name), ['TCOS 4']);
});

test('planFor: is_board alone gives the Core role', () => {
  const p = project({ name: 'P', discord_role_id: 'r', discord_core_role_id: 'core' });
  assert.deepEqual(planFor({ nickname: 'M', staff_dept: [sd(p, { is_board: true })] }).roleIds.sort(), ['core', 'r']);
});

test('planFor: null position = no tag, nickname capped at 32', () => {
  const p = project({ name: 'P' });
  assert.equal(planFor({ nickname: 'Moss', staff_dept: [sd(p)] }).nickname, 'Moss');
  assert.equal(planFor({ nickname: 'M', staff_dept: [sd(p, { position: 'x'.repeat(40) })] }).nickname.length, 32);
});

test('mergeRoles keeps unmanaged roles, swaps managed ones', () => {
  assert.deepEqual(mergeRoles(['mod', 'oldProject'], new Set(['oldProject', 'new']), ['new']), ['mod', 'new']);
});

test('session: round trip with Thai text, tamper and wrong secret rejected', async () => {
  const token = await seal('s3cret', { e: 'a@x.com', gn: 'ขัตติยะ' });
  assert.equal((await unseal('s3cret', token)).gn, 'ขัตติยะ');
  assert.equal(await unseal('other', token), null);
  assert.equal(await unseal('s3cret', token.slice(0, -2) + 'xx'), null);
  assert.equal(await unseal('s3cret', undefined), null);
});

test('verifyDiscordRequest: Ed25519', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const hex = (b) => Buffer.from(b).toString('hex');
  const pub = hex(await crypto.subtle.exportKey('raw', kp.publicKey));
  const sig = hex(await crypto.subtle.sign('Ed25519', kp.privateKey, new TextEncoder().encode('123{"type":1}')));
  assert.equal(await verifyDiscordRequest(pub, sig, '123', '{"type":1}'), true);
  assert.equal(await verifyDiscordRequest(pub, sig, '124', '{"type":1}'), false);
  assert.equal(await verifyDiscordRequest(pub, null, '123', '{"type":1}'), false);
});

test('splitName strips Thai title', () => {
  assert.deepEqual(splitName('นางสาว สมใจ ใจดี'), { title: 'นางสาว', first_name: 'สมใจ', last_name: 'ใจดี' });
  assert.deepEqual(splitName('John Ronald Tolkien'), { title: null, first_name: 'John', last_name: 'Ronald Tolkien' });
});

test('buildSql: projects, memberships, dot rule, duplicates, Discord IDs', () => {
  let n = 0;
  const { sql, warnings, counts } = buildSql(
    {
      config: [
        { name: 'Core Team', roleId: 'core', driveId: null },
        { name: '2026-TWAL', roleId: 'r1', driveId: 'd1' },
      ],
      roles: {
        colIndex: { fullname: 0, nickname: 1, email: 2, coreTeam: 3 },
        roleColumns: [{ index: 4, name: '2026-TWAL' }, { index: 5, name: 'HOUSE' }],
        dataRows: [
          ["นาย A O'Neil", 'Moss', 'A@X.com', 'TRUE', 'Rawtag', '.'],
          ['B B', 'Bee', 'dup@x.com', '', 'x', ''],
          ['C C', 'Cee', 'dup@x.com', '', 'x', ''],
        ],
      },
      base: { headerRowIndex: 0, emailCol: 0, discordUsernameCol: 1, discordIdCol: 2, rows: [['h'], ['a@x.com', 'moss', '111']] },
    },
    () => `uuid-${++n}`
  );
  assert.deepEqual(counts, { projects: 2, staff: 1, staffDept: 2 });
  assert.match(sql, /\('uuid-1', '2026-TWAL', 'r1', 'core', 'd1'\)/);
  assert.match(sql, /\('uuid-3', 'นาย', 'A', 'O''Neil', 'Moss', 'a@x\.com', '111', 'moss'\)/);
  assert.match(sql, /\('uuid-3', 10, 'Rawtag', true\)/);
  assert.match(sql, /\('uuid-3', 11, null, true\)/); // "." → role, no tag
  assert.ok(warnings.some((w) => w.includes('duplicate email dup@x.com')));
  assert.ok(warnings.some((w) => w.includes('"HOUSE" has no Discord role')));
});

test('buildSql: a missing name becomes an empty string, not null (columns are NOT NULL)', () => {
  let n = 0;
  const { sql } = buildSql(
    {
      config: [],
      roles: { colIndex: { fullname: 0, nickname: 1, email: 2, coreTeam: 3 }, roleColumns: [{ index: 4, name: 'P' }], dataRows: [['Cher', '', 'c@x.com', '', 'x']] },
      base: { headerRowIndex: 0, emailCol: 0, discordUsernameCol: 1, discordIdCol: 2, rows: [['h']] },
    },
    () => `uuid-${++n}`
  );
  assert.match(sql, /\('uuid-2', null, 'Cher', '', '', 'c@x\.com', null, null\)/);
});

test('today is the Bangkok date, not the UTC date', () => {
  assert.equal(today(Date.parse('2026-12-31T20:00:00Z')), '2027-01-01');
});

test('discord waits and retries when rate limited', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => (++n === 1 ? Response.json({ retry_after: 0.01 }, { status: 429 }) : Response.json({ ok: true })));
  assert.deepEqual(await discord({}, '/x'), { ok: true });
  assert.equal(n, 2);
});

test('addToSharedDrives leaves Managers and existing Content managers alone', async (t) => {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const env = { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: 'bot@x.com', private_key: pem }) };
  const added = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url).includes('/token')) return Response.json({ access_token: 't' });
    if (init.method === 'POST') return added.push(JSON.parse(init.body).emailAddress), Response.json({});
    if (!String(url).includes('pageToken')) return Response.json({ nextPageToken: '2', permissions: [{ emailAddress: 'reader@x.com', role: 'reader' }] });
    return Response.json({ permissions: [{ emailAddress: 'Boss@x.com', role: 'organizer' }] });
  });
  await addToSharedDrives(env, ['d1'], 'boss@x.com');
  await addToSharedDrives(env, ['d1'], 'reader@x.com');
  assert.deepEqual(added, ['reader@x.com']);
});

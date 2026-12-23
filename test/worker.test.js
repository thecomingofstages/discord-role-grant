import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { seal } from '../src/session.js';

const env = {
  SESSION_SECRET: 'test-secret',
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'k',
  DISCORD_GUILD_ID: 'g1',
  DISCORD_BOT_TOKEN: 't',
  DISCORD_MOD_CHANNEL_ID: 'mod',
  DISCORD_PUBLIC_KEY: '00'.repeat(32),
  GOOGLE_SERVICE_ACCOUNT_KEY: '{}',
};
const staff = {
  _id: 's1',
  email: 'a@x.com',
  nickname: 'Moss',
  staff_dept: [
    {
      deleted_at: null,
      position: 'Rawtag',
      is_head: true,
      department: { _id: 10, name: 'ทั่วไป', deleted_at: null, project: { _id: 'p1', name: 'TCOS 4', deleted_at: null, end_date: null, discord_role_id: 'r4', discord_core_role_id: 'core' } },
    },
  ],
};

let calls;
let realFetch;
beforeEach(() => {
  calls = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', body: init.body && JSON.parse(init.body) };
    calls.push(call);
    const ok = (body) => Response.json(body);
    if (call.url.includes('staff?email=eq.new%40x.com')) return ok([]);
    if (call.url.includes('/rest/v1/registration_request?_id=eq.req9')) return ok([{ _id: 'req9', email: 'a@x.com', department_id: 10, discord_id: 'gone' }]);
    if (call.url.endsWith('/members/gone')) return new Response('Unknown Member', { status: 404 });
    if (call.url.startsWith('https://db.test/rest/v1/department')) return ok([{ _id: 10, name: 'ทั่วไป', project: { name: 'TCOS 4', end_date: null, deleted_at: null } }]);
    if (call.url.endsWith('/rest/v1/registration_request')) return ok([{ _id: 'req1', ...call.body }]);
    if (call.url.endsWith('/channels/mod/messages')) return new Response('Missing Access', { status: 403 });
    if (call.url.startsWith('https://db.test/rest/v1/staff?email')) return ok([staff]);
    if (call.url.startsWith('https://db.test/rest/v1/staff?_id') && call.method === 'PATCH') return ok([{}]);
    if (call.url.startsWith('https://db.test/rest/v1/project')) return ok([{ discord_role_id: 'r3', discord_core_role_id: 'core' }, { discord_role_id: 'r4', discord_core_role_id: null }]);
    if (call.url.endsWith('/guilds/g1/members/u1') && call.method === 'GET') return ok({ roles: ['mod', 'r3'] });
    if (call.url.endsWith('/guilds/g1/members/u1')) return new Response(null, { status: 204 });
    if (call.url.endsWith('/users/@me/channels')) return ok({ id: 'dm1' });
    return ok({ id: 'x' });
  };
});
afterEach(() => (globalThis.fetch = realFetch));

const ctx = () => {
  const pending = [];
  return { waitUntil: (p) => pending.push(p), done: () => Promise.all(pending) };
};

test('POST /confirm saves Discord ID first, swaps managed roles, sets nickname, DMs', async () => {
  const cookie = `sess=${await seal(env.SESSION_SECRET, { d: 'u1', du: 'moss', e: 'a@x.com' })}`;
  const c = ctx();
  const res = await worker.fetch(new Request('https://w.test/confirm', { method: 'POST', headers: { Cookie: cookie } }), env, c);
  await c.done();
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Moss #Rawtag/);

  const saveIdx = calls.findIndex((x) => x.url.includes('/rest/v1/staff?_id=eq.s1') && x.method === 'PATCH');
  const roleIdx = calls.findIndex((x) => x.method === 'PATCH' && x.body?.roles);
  assert.ok(saveIdx >= 0 && saveIdx < roleIdx, 'discord_id saved before roles change');
  assert.equal(calls[saveIdx].body.discord_id, 'u1');
  assert.deepEqual(calls[roleIdx].body.roles, ['mod', 'r4', 'core']); // r3 (managed, not planned) removed
  assert.ok(calls.some((x) => x.body?.nick === 'Moss #Rawtag'));
  assert.ok(calls.some((x) => x.url.endsWith('/channels/dm1/messages')));
});

test('POST /confirm without a session is rejected', async () => {
  const res = await worker.fetch(new Request('https://w.test/confirm', { method: 'POST' }), env, ctx());
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('POST /interactions rejects a bad signature', async () => {
  const req = new Request('https://w.test/interactions', {
    method: 'POST',
    headers: { 'X-Signature-Ed25519': '00'.repeat(64), 'X-Signature-Timestamp': '1' },
    body: '{"type":1}',
  });
  assert.equal((await worker.fetch(req, env, ctx())).status, 401);
});

test('POST /apply removes the request if the moderator message cannot be posted', async (t) => {
  t.mock.method(console, 'error', () => {});
  const cookie = `sess=${await seal(env.SESSION_SECRET, { d: 'u2', du: 'new', e: 'new@x.com' })}`;
  const body = new URLSearchParams({ first_name: 'N', last_name: 'W', nickname: 'New', department_id: '10' });
  const res = await worker.fetch(new Request('https://w.test/apply', { method: 'POST', headers: { Cookie: cookie }, body }), env, ctx());
  assert.equal(res.status, 500);
  assert.ok(calls.some((x) => x.method === 'DELETE' && x.url.endsWith('/registration_request?_id=eq.req1')));
});

test('approve stays approved when Discord roles cannot be given', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const hex = (b) => Buffer.from(b).toString('hex');
  const body = JSON.stringify({ type: 3, token: 'tok', data: { custom_id: 'approve:req9' }, member: { permissions: String(1 << 28), user: { id: 'mod1' } } });
  const headers = {
    'X-Signature-Ed25519': hex(await crypto.subtle.sign('Ed25519', kp.privateKey, new TextEncoder().encode('1' + body))),
    'X-Signature-Timestamp': '1',
  };
  const c = ctx();
  const publicKey = hex(await crypto.subtle.exportKey('raw', kp.publicKey));
  await worker.fetch(new Request('https://w.test/interactions', { method: 'POST', headers, body }), { ...env, DISCORD_PUBLIC_KEY: publicKey }, c);
  await c.done();
  assert.ok(!calls.some((x) => x.body?.status === 'pending'), 'must not reopen: Reject would leave the staff row');
  assert.ok(calls.some((x) => x.body?.content?.startsWith('Approved a@x.com, but roles were not given')));
});

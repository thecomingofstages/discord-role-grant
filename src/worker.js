import { planFor, mergeRoles, isActiveProject } from './assignment.js';
import { db, findStaff, insert, update } from './db.js';
import { discord, post, patch, dm, verifyDiscordRequest, discordOAuthUser } from './discord.js';
import { googleOAuthUser, addToSharedDrives } from './google.js';
import { seal, unseal, readCookie, sessionCookie } from './session.js';
import * as P from './pages.js';

class UserError extends Error {}

const MANAGE_ROLES = 1n << 28n;
const EPHEMERAL = 64;
const json = (body) => Response.json(body);
const redirect = (url, cookie) => new Response(null, { status: 302, headers: { Location: url, ...(cookie && { 'Set-Cookie': cookie }) } });
const expired = () => P.message('ลิงก์หมดอายุ', 'กรุณากดปุ่ม "ลงทะเบียน" ใน Discord ใหม่อีกครั้ง', { status: 400 });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === 'POST /interactions') return await interactions(request, env, ctx);
      if (route === 'GET /health') return new Response('ok');
      if (route === 'GET /start') return await start(url, env);
      if (route === 'GET /discord/callback') return await discordCallback(request, url, env);

      const session = await unseal(env.SESSION_SECRET, readCookie(request));
      if (route === 'GET /google') return await google(url, env, session);
      if (route === 'GET /google/callback') return await googleCallback(url, env, session);
      if (!session?.e) return expired();
      if (route === 'POST /confirm') return await confirm(env, ctx, session);
      if (route === 'GET /cancel') return P.message('ยกเลิกแล้ว', `ขอให้ติดต่อ${P.ADMIN_CONTACT} เพื่อรับยศเองต่อไปครับ`);
      if (route === 'GET /not-found/filled') return P.alreadyFilledPage(session.e);
      if (route === 'GET /apply') return P.applyPage(session, await openDepartments(env));
      if (route === 'POST /apply') return await apply(request, env, session);
      return new Response('Not found', { status: 404 });
    } catch (err) {
      if (err instanceof UserError) return P.message('ทำรายการไม่สำเร็จ', err.message, { status: 400 });
      console.error(route, err);
      return P.message('พบปัญหา', `ระบบขัดข้อง กรุณาลองใหม่ หรือติดต่อ${P.ADMIN_CONTACT}`, { status: 500 });
    }
  },
};

// ---- Sign-in flow: /start → Discord (identify) → Google → confirm page or not-found ----

async function start(url, env) {
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.DISCORD_APPLICATION_ID,
    response_type: 'code',
    scope: 'identify',
    redirect_uri: `${url.origin}/discord/callback`,
    state,
    prompt: 'none', // skips Discord's Authorize screen after the first time
  });
  return redirect(`https://discord.com/oauth2/authorize?${params}`, sessionCookie(await seal(env.SESSION_SECRET, { st: state })));
}

async function discordCallback(request, url, env) {
  const session = await unseal(env.SESSION_SECRET, readCookie(request));
  if (url.searchParams.get('error')) return P.message('ยกเลิกแล้ว', 'ยกเลิกการเข้าสู่ระบบ Discord แล้ว ปิดหน้านี้ได้เลยครับ');
  if (!session?.st || session.st !== url.searchParams.get('state')) return expired();
  const user = await discordOAuthUser(env, url.searchParams.get('code'), `${url.origin}/discord/callback`);
  const cookie = sessionCookie(await seal(env.SESSION_SECRET, { d: user.id, du: user.username }));
  return redirect(`${url.origin}/google`, cookie);
}

async function google(url, env, session) {
  if (!session?.d) return expired();
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${url.origin}/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state,
  });
  if (url.searchParams.get('switch')) params.set('prompt', 'select_account');
  const cookie = sessionCookie(await seal(env.SESSION_SECRET, { d: session.d, du: session.du, st: state }));
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`, cookie);
}

async function googleCallback(url, env, session) {
  if (url.searchParams.get('error')) return P.message('ยกเลิกแล้ว', 'ยกเลิกการเข้าสู่ระบบ Google แล้ว ปิดหน้านี้ได้เลยครับ');
  if (!session?.d || session.st !== url.searchParams.get('state')) return expired();
  const user = await googleOAuthUser(env, url.searchParams.get('code'), `${url.origin}/google/callback`);
  const email = user.email.trim().toLowerCase();
  const next = { d: session.d, du: session.du, e: email, gn: user.given_name || '', fn: user.family_name || '' };
  const headers = { 'Set-Cookie': sessionCookie(await seal(env.SESSION_SECRET, next)) };

  const staff = await findStaff(env, email);
  if (!staff) return withHeaders(P.notFoundPage(email), headers);
  return withHeaders(P.confirmPage(staff, planFor(staff), session.du), headers);
}

const withHeaders = (res, headers) => {
  for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
};

async function confirm(env, ctx, session) {
  const staff = await findStaff(env, session.e);
  if (!staff) return P.notFoundPage(session.e);
  const plan = await grant(env, ctx, staff, session.d, session.du);
  return P.donePage(env, plan.activeProjects, `ได้รับยศและเปลี่ยนชื่อเป็น "${plan.nickname}" แล้ว`);
}

// ---- Granting: save Discord ID, set roles + nickname, then Drive access + DM in the background ----

async function grant(env, ctx, staff, discordId, discordUsername) {
  const plan = planFor(staff);
  const memberPath = `/guilds/${env.DISCORD_GUILD_ID}/members/${discordId}`;
  const member = await discord(env, memberPath).catch((e) => {
    if (e.status === 404) throw new UserError('ยังไม่ได้เข้า Discord Server กรุณาเข้า Server ก่อนแล้วลงทะเบียนใหม่ครับ');
    throw e;
  });

  // Discord ID is stored only now, after the user confirmed (or a moderator approved).
  await update(env, `staff?_id=eq.${staff._id}`, {
    discord_id: discordId,
    discord_username: discordUsername,
    registered_at: new Date().toISOString(),
  }).catch((e) => {
    if (e.status === 409) throw new UserError(`บัญชี Discord นี้ผูกกับอีเมลอื่นอยู่แล้ว กรุณาติดต่อ${P.ADMIN_CONTACT}`);
    throw e;
  });

  const projects = await db(env, 'project?select=discord_role_id,discord_core_role_id');
  const managed = new Set(projects.flatMap((p) => [p.discord_role_id, p.discord_core_role_id]).filter(Boolean));
  await patch(env, memberPath, { roles: mergeRoles(member.roles, managed, plan.roleIds) });
  // Fails for the server owner or anyone above the bot's role; roles are already applied.
  await patch(env, memberPath, { nick: plan.nickname }).catch((e) => console.error('nickname', e.message));

  ctx.waitUntil(
    Promise.allSettled([
      addToSharedDrives(env, plan.activeProjects.map((p) => p.shared_drive_id).filter(Boolean), staff.email),
      dm(env, discordId, welcomeMessage(plan)),
    ]).then((rs) => rs.filter((r) => r.status === 'rejected').forEach((r) => console.error('post-grant', r.reason)))
  );
  return plan;
}

function welcomeMessage(plan) {
  const lines = plan.activeProjects.map((p) =>
    [
      `**${p.name}**`,
      p.orientation_at && `- ปฐมนิเทศ: ${P.thaiDateTime(p.orientation_at)}`,
      p.orientation_meet_link && `- Google Meet: ${p.orientation_meet_link}`,
      p.shared_drive_id && `- อย่าลืมเช็ค Shared Drive: https://drive.google.com/drive/folders/${p.shared_drive_id}`,
    ]
      .filter(Boolean)
      .join('\n')
  );
  return { content: [`## ✅ ลงทะเบียนเรียบร้อย — ${plan.nickname}`, ...lines].join('\n\n').slice(0, 2000) };
}

// ---- Self-registration ----

async function openDepartments(env) {
  const rows = await db(env, 'department?deleted_at=is.null&select=_id,name,project(name,end_date,deleted_at)&order=_id');
  return rows.filter((d) => isActiveProject(d.project));
}

async function apply(request, env, session) {
  if (await findStaff(env, session.e)) return P.message('มีข้อมูลอยู่แล้ว', 'อีเมลนี้อยู่ในระบบแล้ว กรุณากดปุ่ม "ลงทะเบียน" ใน Discord ใหม่อีกครั้ง');
  const form = await request.formData();
  const f = (k, max) => (form.get(k) || '').toString().trim().slice(0, max) || null;
  const departments = await openDepartments(env);
  const dept = departments.find((d) => String(d._id) === form.get('department_id'));
  const row = {
    email: session.e,
    title: P.TITLES.includes(f('title', 10)) ? f('title', 10) : null,
    first_name: f('first_name', 100),
    last_name: f('last_name', 100),
    nickname: f('nickname', 50),
    phone: f('phone', 10),
    line_id: f('line_id', 100),
    department_id: dept?._id,
    position: f('position', 30),
    discord_id: session.d,
    discord_username: session.du,
  };
  if (!row.first_name || !row.last_name || !row.nickname || !dept) return P.applyPage(session, departments, 'กรุณากรอกช่องที่มี * ให้ครบ');
  if (row.phone && !/^[0-9]{9,10}$/.test(row.phone)) return P.applyPage(session, departments, 'เบอร์โทรต้องเป็นตัวเลข 9–10 หลัก');

  const req = await insert(env, 'registration_request', row).catch((e) => {
    if (e.status === 409) throw new UserError('มีคำขอของอีเมลนี้รออนุมัติอยู่แล้ว กรุณารอผู้ดูแลตรวจสอบครับ');
    throw e;
  });
  const msg = await post(env, `/channels/${env.DISCORD_MOD_CHANNEL_ID}/messages`, requestMessage(req, dept)).catch(async (e) => {
    // Without the message nobody can approve it, and a pending row blocks applying again.
    await db(env, `registration_request?_id=eq.${req._id}`, { method: 'DELETE' });
    throw e;
  });
  await update(env, `registration_request?_id=eq.${req._id}`, { mod_message_id: msg.id });

  return P.message('ส่งคำขอแล้ว', 'รอผู้ดูแลอนุมัติ เมื่ออนุมัติแล้วจะได้รับยศและข้อความใน DM ครับ', {
    redirect: { after: 8, url: P.discordUrl(env) },
  });
}

function requestMessage(req, dept, status) {
  const field = (name, value) => ({ name, value: String(value || '—').slice(0, 1024), inline: true });
  return {
    embeds: [
      {
        title: status ? `คำขอลงทะเบียน — ${status}` : 'คำขอลงทะเบียนใหม่ ⚠️',
        color: status ? (status.startsWith('อนุมัติ') ? 0x23a55a : 0xf23f43) : 0xf0b232,
        fields: [
          field('ชื่อ', [req.title, req.first_name, req.last_name].filter(Boolean).join(' ')),
          field('ชื่อเล่น', req.nickname),
          field('Email', req.email),
          field('เบอร์โทร', req.phone),
          field('LINE', req.line_id),
          field('ฝ่าย', `${dept.project.name} › ${dept.name}`),
          field('ตำแหน่ง', req.position),
          field('Discord', `<@${req.discord_id}> (@${req.discord_username})`),
        ],
        footer: { text: 'Self-registered — will be flagged in staff' },
      },
    ],
    components: status
      ? []
      : [
          {
            type: 1,
            components: [
              { type: 2, style: 3, label: 'Approve', custom_id: `approve:${req._id}` },
              { type: 2, style: 4, label: 'Reject', custom_id: `reject:${req._id}` },
            ],
          },
        ],
  };
}

// ---- Discord interactions endpoint ----

async function interactions(request, env, ctx) {
  const body = await request.text();
  const valid = await verifyDiscordRequest(
    env.DISCORD_PUBLIC_KEY,
    request.headers.get('X-Signature-Ed25519'),
    request.headers.get('X-Signature-Timestamp'),
    body
  );
  if (!valid) return new Response('invalid request signature', { status: 401 });

  const i = JSON.parse(body);
  if (i.type === 1) return json({ type: 1 }); // PING

  const origin = new URL(request.url).origin;
  const registerButton = { type: 1, components: [{ type: 2, style: 5, label: 'ลงทะเบียน', url: `${origin}/start` }] };
  const ephemeral = (content, components = []) => json({ type: 4, data: { flags: EPHEMERAL, content, components } });

  // /register and the old pre-Worker panel button both just hand out the link.
  if ((i.type === 2 && i.data.name === 'register') || (i.type === 3 && i.data.custom_id === 'start_register')) {
    return ephemeral('## กดปุ่มข้างล่างนี้ได้เลย\nขอให้ใช้บัญชีที่ดู Shared Drive ของ TCOS ในการลงทะเบียนครับ', [registerButton]);
  }

  if (i.type === 2 && i.data.name === 'setup-register') {
    const channelId = i.data.options[0].value;
    await post(env, `/channels/${channelId}/messages`, {
      embeds: [
        {
          title: 'สำหรับทีมงานที่เข้ามาใหม่',
          description: 'ขอให้กดปุ่ม "ลงทะเบียน" ข้างล่างนี้ เพื่อยืนยันตัวตนทีมงานก่อนเข้าใช้ Discord Server ต่อไปครับ',
          color: 0x2596be,
        },
      ],
      components: [registerButton],
    });
    return ephemeral(`✅ Registration button posted in <#${channelId}>.`);
  }

  if (i.type === 3 && /^(approve|reject):/.test(i.data.custom_id)) {
    if (!(BigInt(i.member?.permissions || 0) & MANAGE_ROLES)) return ephemeral('ต้องมีสิทธิ์ Manage Roles');
    const [action, requestId] = i.data.custom_id.split(':');
    ctx.waitUntil(review(env, ctx, i, action, requestId).catch((e) => console.error('review', e)));
    return json({ type: 6 }); // ack now; Discord allows only 3 seconds
  }

  return ephemeral('Unknown interaction');
}

async function review(env, ctx, i, action, requestId) {
  const followup = (content) => post(env, `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}`, { content, flags: EPHEMERAL });
  const original = `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`;
  const moderator = i.member.user.id;

  // Claim the request atomically so two moderators can't both act on it.
  const [req] = await update(env, `registration_request?_id=eq.${requestId}&status=eq.pending`, {
    status: action === 'approve' ? 'approved' : 'rejected',
    reviewed_by: moderator,
    reviewed_at: new Date().toISOString(),
  });
  if (!req) return followup('คำขอนี้ถูกจัดการไปแล้ว');
  const [dept] = await db(env, `department?_id=eq.${req.department_id}&select=_id,name,project(name)`);

  if (action === 'reject') {
    await patch(env, original, requestMessage(req, dept, 'ปฏิเสธแล้ว ❌'));
    await dm(env, req.discord_id, { content: `คำขอลงทะเบียนไม่ได้รับการอนุมัติ ขอให้ติดต่อ${P.ADMIN_CONTACT} ครับ` }).catch((e) =>
      console.error('dm', e.message)
    );
    return followup(`Rejected ${req.email}`);
  }

  try {
    let staff = await findStaff(env, req.email);
    if (!staff) {
      const { title, first_name, last_name, nickname, email, phone, line_id } = req;
      staff = await insert(env, 'staff', { title, first_name, last_name, nickname, email, phone, line_id, flagged: true });
    }
    await insert(env, 'staff_dept', { staff_id: staff._id, department_id: req.department_id, position: req.position }).catch((e) => {
      if (e.status !== 409) throw e; // already in that department
    });
    await update(env, `registration_request?_id=eq.${req._id}`, { staff_id: staff._id });
  } catch (e) {
    // Put it back so a moderator can retry.
    await update(env, `registration_request?_id=eq.${req._id}`, { status: 'pending', reviewed_by: null, reviewed_at: null });
    return followup(`❌ ${e.message}`.slice(0, 2000));
  }

  // The staff row exists now, so the request stays approved: reopening it would let "Reject" leave that row behind.
  await patch(env, original, requestMessage(req, dept, 'อนุมัติแล้ว ✅'));
  try {
    const plan = await grant(env, ctx, await findStaff(env, req.email), req.discord_id, req.discord_username);
    return followup(`Approved — ${plan.nickname}`);
  } catch (e) {
    return followup(`Approved ${req.email}, but roles were not given. Ask them to press ลงทะเบียน again.\n${e.message}`.slice(0, 2000));
  }
}

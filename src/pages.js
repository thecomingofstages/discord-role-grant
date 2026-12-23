export const ADMIN_CONTACT = 'ขัตมอส (lineid: mossyplays)';
const TITLES = ['เด็กชาย', 'เด็กหญิง', 'นาย', 'นาง', 'นางสาว'];

export const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const thaiDateTime = (iso) =>
  new Date(iso).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'full', timeStyle: 'short' });

export const discordUrl = (env) => `https://discord.com/channels/${env.DISCORD_GUILD_ID}`;

export function page(title, body, { redirect, status = 200, headers = {} } = {}) {
  const html = `<!DOCTYPE html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${redirect ? `<meta http-equiv="refresh" content="${redirect.after};url=${esc(redirect.url)}">` : ''}
<title>${esc(title)}</title>
<style>
  body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#2b2d31;color:#f2f3f5}
  main{background:#313338;padding:28px 32px;border-radius:8px;width:min(480px,92vw);line-height:1.5}
  h1{font-size:1.25rem;margin:0 0 12px}
  dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:16px 0} dt{color:#b5bac1} dd{margin:0}
  label{display:block;margin:12px 0 4px;color:#b5bac1}
  input,select{width:100%;box-sizing:border-box;padding:8px;border-radius:4px;border:1px solid #1e1f22;background:#1e1f22;color:#f2f3f5;font:inherit}
  .btn{display:inline-block;margin:16px 8px 0 0;padding:10px 18px;border:0;border-radius:4px;background:#5865f2;color:#fff;font:inherit;text-decoration:none;cursor:pointer}
  .btn.alt{background:#4e5058} .muted{color:#b5bac1;font-size:.9rem} a{color:#00a8fc}
  .project{border-top:1px solid #4e5058;padding-top:12px;margin-top:12px}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
}

export const message = (title, text, opts) => page(title, `<p>${esc(text)}</p>`, opts);

export function confirmPage(staff, plan, discordUsername) {
  const rows = plan.memberships
    .map((m) => `<li>${esc(m.project)} › ${esc(m.department)}${m.position ? ` (#${esc(m.position)})` : ''}${m.core ? ' — Core' : ''}</li>`)
    .join('');
  return page(
    'ตรวจสอบข้อมูลก่อนรับยศ',
    `<dl>
      <dt>ชื่อ</dt><dd>${esc([staff.title, staff.first_name, staff.last_name].filter(Boolean).join(' '))}</dd>
      <dt>ชื่อเล่น</dt><dd>${esc(staff.nickname)}</dd>
      <dt>Email</dt><dd>${esc(staff.email)}</dd>
      <dt>Discord</dt><dd>@${esc(discordUsername)}</dd>
      <dt>ชื่อใน Server</dt><dd>${esc(plan.nickname)}</dd>
    </dl>
    <p>ทีม (Role ที่จะได้รับ)</p><ul>${rows || '<li>ไม่มีโครงการที่กำลังดำเนินอยู่</li>'}</ul>
    ${staff.registered_at ? `<p class="muted">เคยลงทะเบียนแล้วเมื่อ ${esc(thaiDateTime(staff.registered_at))} (@${esc(staff.discord_username)})</p>` : ''}
    <form method="post" action="/confirm"><button class="btn">ข้อมูลถูกต้อง</button>
    <a class="btn alt" href="/cancel">ยกเลิกการรับยศ</a></form>`
  );
}

export function donePage(env, projects, intro) {
  const list = projects
    .map(
      (p) => `<div class="project"><strong>${esc(p.name)}</strong>
      ${p.orientation_at ? `<div>ปฐมนิเทศ: ${esc(thaiDateTime(p.orientation_at))}</div>` : ''}
      ${p.orientation_meet_link ? `<div>Google Meet: <a href="${esc(p.orientation_meet_link)}">${esc(p.orientation_meet_link)}</a></div>` : ''}
      ${p.shared_drive_id ? `<div>อย่าลืมเช็ค <a href="https://drive.google.com/drive/folders/${esc(p.shared_drive_id)}">Shared Drive ของโครงการ</a> ด้วยนะครับ</div>` : ''}
      </div>`
    )
    .join('');
  return page(
    'เรียบร้อยครับ ✅',
    `<p>${esc(intro)}</p>${list}
     <p class="muted">ข้อมูลนี้ส่งเข้า DM ใน Discord ด้วย กำลังพากลับไป Discord ใน 15 วินาที…</p>
     <a class="btn" href="${esc(discordUrl(env))}">กลับไป Discord</a>`,
    { redirect: { after: 15, url: discordUrl(env) } }
  );
}

export const notFoundPage = (email) =>
  page(
    'ไม่พบอีเมลนี้ในระบบ',
    `<p>ไม่พบอีเมลล์: <strong>${esc(email)}</strong><br>- กรุณาตรวจสอบอีเมลที่ให้มาอีกครั้ง</p>
     <p>เคยกรอกฟอร์มยืนยันการเป็นทีมงาน (Confirmation form) แล้วหรือยัง?</p>
     <a class="btn" href="/not-found/filled">กรอกแล้ว</a><a class="btn alt" href="/apply">ยังไม่ได้กรอก</a>`
  );

export const alreadyFilledPage = (email) =>
  page(
    'อาจใช้อีเมลคนละบัญชี',
    `<p>ระบบไม่พบ <strong>${esc(email)}</strong> อาจเป็นเพราะตอนกรอกฟอร์มใช้อีเมลอื่น ลองเข้าสู่ระบบด้วยบัญชี Google อื่นดูครับ</p>
     <a class="btn" href="/google?switch=1">ลองใช้อีเมลอื่น</a>
     <p class="muted">ถ้ายังไม่ได้ ขอให้ติดต่อ${esc(ADMIN_CONTACT)} เพื่อเพิ่ม Role ให้เองต่อไปครับ</p>`
  );

export function applyPage(session, departments, error = '') {
  const field = (name, label, attrs = '') =>
    `<label for="${name}">${label}</label><input id="${name}" name="${name}" ${attrs}>`;
  return page(
    'ลงทะเบียนทีมงานใหม่',
    `${error ? `<p style="color:#f23f43">${esc(error)}</p>` : ''}
    <form method="post" action="/apply">
      <dl><dt>Email</dt><dd>${esc(session.e)}</dd><dt>Discord</dt><dd>@${esc(session.du)}</dd></dl>
      <label for="title">คำนำหน้า</label><select id="title" name="title"><option value=""></option>${TITLES.map((t) => `<option>${t}</option>`).join('')}</select>
      ${field('first_name', 'ชื่อจริง *', `required maxlength="100" value="${esc(session.gn)}"`)}
      ${field('last_name', 'นามสกุล *', `required maxlength="100" value="${esc(session.fn)}"`)}
      ${field('nickname', 'ชื่อเล่น *', 'required maxlength="50"')}
      ${field('phone', 'เบอร์โทร', 'inputmode="numeric" pattern="[0-9]{9,10}" maxlength="10"')}
      ${field('line_id', 'LINE ID', 'maxlength="100"')}
      <label for="department_id">ฝ่าย *</label><select id="department_id" name="department_id" required><option value=""></option>
        ${departments.map((d) => `<option value="${d._id}">${esc(d.project.name)} › ${esc(d.name)}</option>`).join('')}</select>
      ${field('position', 'ตำแหน่ง (จะแสดงเป็น #ตำแหน่ง ในชื่อ)', 'maxlength="30"')}
      <button class="btn">ส่งคำขอ</button>
    </form>`
  );
}

export { TITLES };

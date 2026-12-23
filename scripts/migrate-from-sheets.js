// One-time import: Google Sheets (ROLES, CONFIG, BASE DATA) → SQL for Supabase.
// Run with the OLD bot's .env (SPREADSHEET_ID + service account):
//   node --env-file=.env scripts/migrate-from-sheets.js   (writes supabase/seed-from-sheets.sql — contains personal data, gitignored)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TITLES = ['เด็กชาย', 'เด็กหญิง', 'นางสาว', 'นาย', 'นาง']; // longest prefix first
const DEFAULT_DEPARTMENT = 'ทั่วไป'; // the sheet has no ฝ่าย; one per project, rename/split later in Supabase

const lit = (v) => (v === null || v === undefined ? 'null' : typeof v === 'boolean' || typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const cell = (row, i) => (row[i] ?? '').toString().trim();
const isChecked = (v) => v === true || ['true', 'checked', 'yes', '1', 'x', '✓'].includes(String(v ?? '').trim().toLowerCase());

export function splitName(fullname) {
  let rest = fullname.trim();
  const title = TITLES.find((t) => rest.startsWith(t)) ?? null;
  if (title) rest = rest.slice(title.length).trim();
  const [first = '', ...last] = rest.split(/\s+/);
  return { title, first_name: first, last_name: last.join(' ') };
}

/**
 * config: [{ name, roleId, driveId }]; roles: getRolesSheetData() result; base: getBaseDataSheetData() result.
 * Returns { sql, warnings }. Pure, so it's unit-tested.
 */
export function buildSql({ config, roles, base }, uuid = () => crypto.randomUUID()) {
  const warnings = [];
  const cfg = new Map(config.map((c) => [c.name, c]));
  const coreRoleId = cfg.get('Core Team')?.roleId ?? null;

  const projects = roles.roleColumns.map((col, i) => ({
    _id: uuid(),
    name: col.name,
    colIndex: col.index,
    deptId: 10 + i,
    discord_role_id: cfg.get(col.name)?.roleId ?? null,
    shared_drive_id: cfg.get(col.name)?.driveId ?? null,
  }));
  for (const p of projects) if (!p.discord_role_id) warnings.push(`project "${p.name}" has no Discord role ID in CONFIG`);

  // Discord IDs already recorded in BASE DATA, by email (skip ambiguous ones).
  const discordByEmail = new Map();
  const baseCount = new Map();
  for (const row of base.rows.slice(base.headerRowIndex + 1)) {
    const email = cell(row, base.emailCol).toLowerCase();
    if (!email) continue;
    baseCount.set(email, (baseCount.get(email) || 0) + 1);
    const id = cell(row, base.discordIdCol);
    if (id) discordByEmail.set(email, { id, username: cell(row, base.discordUsernameCol) });
  }

  const emailCount = new Map();
  for (const row of roles.dataRows) {
    const e = cell(row, roles.colIndex.email).toLowerCase();
    if (e) emailCount.set(e, (emailCount.get(e) || 0) + 1);
  }

  const staff = [];
  const staffDept = [];
  const seenDiscord = new Set();
  for (const row of roles.dataRows) {
    const email = cell(row, roles.colIndex.email).toLowerCase();
    if (!email) continue;
    if (emailCount.get(email) > 1) {
      if (!warnings.some((w) => w.includes(email))) warnings.push(`duplicate email ${email} in ROLES — skipped, add manually`);
      continue;
    }
    const name = splitName(cell(row, roles.colIndex.fullname));
    const nickname = cell(row, roles.colIndex.nickname);
    if (!name.first_name || !name.last_name || !nickname) warnings.push(`${email}: missing first/last/nickname — fill in Supabase`);

    let discord = baseCount.get(email) === 1 ? discordByEmail.get(email) : undefined;
    if (discord && seenDiscord.has(discord.id)) {
      warnings.push(`${email}: Discord ID ${discord.id} already used by another email — not imported`);
      discord = undefined;
    }
    if (discord) seenDiscord.add(discord.id);

    const s = { _id: uuid(), email, ...name, nickname, discord_id: discord?.id ?? null, discord_username: discord?.username || null };
    staff.push(s);

    const core = isChecked(row[roles.colIndex.coreTeam]);
    const memberOf = projects.filter((p) => cell(row, p.colIndex));
    if (core && memberOf.length === 0) warnings.push(`${email}: Core Team but in no project column — add staff_dept manually`);
    for (const p of memberOf) {
      const value = cell(row, p.colIndex);
      staffDept.push({ staff_id: s._id, department_id: p.deptId, position: value === '.' ? null : value, is_board: core });
    }
  }

  const values = (rows, cols) => rows.map((r) => `  (${cols.map((c) => lit(r[c])).join(', ')})`).join(',\n');
  const sql = [
    'begin;',
    `insert into project (_id, name, discord_role_id, discord_core_role_id, shared_drive_id) values\n${values(
      projects.map((p) => ({ ...p, discord_core_role_id: coreRoleId })),
      ['_id', 'name', 'discord_role_id', 'discord_core_role_id', 'shared_drive_id']
    )};`,
    `insert into department (_id, project_id, name) values\n${values(
      projects.map((p) => ({ _id: p.deptId, project_id: p._id, name: DEFAULT_DEPARTMENT })),
      ['_id', 'project_id', 'name']
    )};`,
    staff.length &&
      `insert into staff (_id, title, first_name, last_name, nickname, email, discord_id, discord_username) values\n${values(staff, [
        '_id', 'title', 'first_name', 'last_name', 'nickname', 'email', 'discord_id', 'discord_username',
      ])};`,
    staffDept.length &&
      `insert into staff_dept (staff_id, department_id, position, is_board) values\n${values(staffDept, [
        'staff_id', 'department_id', 'position', 'is_board',
      ])};`,
    // Department ids were set explicitly; move the counter past them.
    "select setval(pg_get_serial_sequence('department', '_id'), (select max(_id) from department));",
    'commit;',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { sql: projects.length ? sql + '\n' : '', warnings, counts: { projects: projects.length, staff: staff.length, staffDept: staffDept.length } };
}

async function main() {
  const { default: sheets } = await import('./sheets.cjs');
  const client = await sheets.getSheetsClient();
  const res = await client.spreadsheets.values.get({
    spreadsheetId: process.env.SPREADSHEET_ID,
    range: `${process.env.CONFIG_SHEET_NAME || 'CONFIG'}!A1:Z`,
  });
  const [header = [], ...rows] = res.data.values || [];
  const driveCol = header.findIndex((h) => /shared\s*drive\s*id/i.test(h));
  const config = rows
    .map((r) => ({ name: cell(r, 0), roleId: cell(r, 1) || null, driveId: driveCol >= 0 ? cell(r, driveCol) || null : null }))
    .filter((c) => c.name);

  const { sql, warnings, counts } = buildSql({
    config,
    roles: await sheets.getRolesSheetData(),
    base: await sheets.getBaseDataSheetData(),
  });
  const out = fileURLToPath(new URL('../supabase/seed-from-sheets.sql', import.meta.url));
  writeFileSync(out, sql);
  console.error(`Wrote ${out}: ${counts.projects} projects, ${counts.staff} staff, ${counts.staffDept} memberships`);
  for (const w of warnings) console.error(`WARN ${w}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

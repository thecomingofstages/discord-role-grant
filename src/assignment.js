// Pure: what a staff row (with nested staff_dept → department → project) should get in Discord.

// The date in Thailand (UTC+7, no daylight saving), so a project ends at Thai midnight.
export const today = (now = Date.now()) => new Date(now + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const isActiveProject = (p, day = today()) => !p.deleted_at && (!p.end_date || p.end_date >= day);

export function planFor(staff, day = today()) {
  const rows = (staff.staff_dept || []).filter(
    (sd) => !sd.deleted_at && !sd.department.deleted_at && !sd.department.project.deleted_at
  );
  const roleIds = new Set();
  const tags = [];
  const activeProjects = new Map();
  const memberships = [];

  for (const sd of rows) {
    const p = sd.department.project;
    // Roles from every project they were in (alumni keep old project roles).
    if (p.discord_role_id) roleIds.add(p.discord_role_id);
    if ((sd.is_head || sd.is_board) && p.discord_core_role_id) roleIds.add(p.discord_core_role_id);
    if (!isActiveProject(p, day)) continue;

    activeProjects.set(p._id, p);
    memberships.push({ project: p.name, department: sd.department.name, position: sd.position, core: sd.is_head || sd.is_board });
    const tag = sd.position?.trim();
    if (tag && !tags.includes(`#${tag}`)) tags.push(`#${tag}`);
  }

  return {
    roleIds: [...roleIds],
    nickname: [staff.nickname, ...tags].join(' ').slice(0, 32), // Discord nickname limit
    activeProjects: [...activeProjects.values()],
    memberships,
  };
}

// Keep roles the bot doesn't manage, swap the managed ones for the planned set.
export const mergeRoles = (current, managed, planned) => [...new Set([...current.filter((r) => !managed.has(r)), ...planned])];

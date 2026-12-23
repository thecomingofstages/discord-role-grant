// Minimal Supabase (PostgREST) client using the service-role key; RLS blocks everyone else.
export async function db(env, path, init = {}) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...init.headers,
    },
  });
  if (!res.ok) {
    const err = new Error(`Supabase ${init.method || 'GET'} ${path} → ${res.status}: ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

const STAFF_SELECT =
  '*,staff_dept(position,is_head,is_board,deleted_at,department(_id,name,deleted_at,project(*)))';

export async function findStaff(env, email) {
  const rows = await db(env, `staff?email=eq.${encodeURIComponent(email)}&deleted_at=is.null&select=${STAFF_SELECT}`);
  return rows[0] ?? null;
}

export const insert = (env, table, row) => db(env, table, { method: 'POST', body: JSON.stringify(row) }).then((r) => r[0]);
export const update = (env, tableAndFilter, row) => db(env, tableAndFilter, { method: 'PATCH', body: JSON.stringify(row) });

const API = 'https://discord.com/api/v10';

export async function discord(env, path, init = {}) {
  const request = () =>
    fetch(API + path, {
      ...init,
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json', ...init.headers },
    });
  let res = await request();
  // Many staff registering at once hit Discord's rate limit; wait as told, but stay inside the Worker's time limit.
  for (let attempt = 0; res.status === 429 && attempt < 2; attempt++) {
    const { retry_after = 1 } = await res.clone().json().catch(() => ({}));
    if (retry_after > 5) break;
    await new Promise((resolve) => setTimeout(resolve, retry_after * 1000));
    res = await request();
  }
  if (!res.ok) {
    const err = new Error(`Discord ${init.method || 'GET'} ${path} → ${res.status}: ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export const post = (env, path, body) => discord(env, path, { method: 'POST', body: JSON.stringify(body) });
export const patch = (env, path, body) => discord(env, path, { method: 'PATCH', body: JSON.stringify(body) });

export async function dm(env, userId, message) {
  const channel = await post(env, '/users/@me/channels', { recipient_id: userId });
  return post(env, `/channels/${channel.id}/messages`, message);
}

const hex = (s) => Uint8Array.from(s.match(/../g) || [], (b) => parseInt(b, 16));

// Discord signs every interaction with Ed25519; reject anything that doesn't verify.
export async function verifyDiscordRequest(publicKeyHex, signatureHex, timestamp, body) {
  if (!signatureHex || !timestamp) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hex(publicKeyHex), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hex(signatureHex), new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

export async function discordOAuthUser(env, code, redirectUri) {
  const tokenRes = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${btoa(`${env.DISCORD_APPLICATION_ID}:${env.DISCORD_CLIENT_SECRET}`)}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
  });
  const token = await tokenRes.json();
  if (!token.access_token) throw new Error(`Discord token exchange failed: ${JSON.stringify(token)}`);
  const user = await (await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token.access_token}` } })).json();
  if (!user.id) throw new Error(`Discord /users/@me failed: ${JSON.stringify(user)}`);
  return user;
}

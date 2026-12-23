const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export async function googleOAuthUser(env, code, redirectUri) {
  const token = await (
    await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    })
  ).json();
  if (!token.access_token) throw new Error(`Google token exchange failed: ${JSON.stringify(token)}`);
  const user = await (
    await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token.access_token}` } })
  ).json();
  if (!user.email || user.email_verified === false) throw new Error('Google account has no verified email');
  return user;
}

const b64u = (s) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Service-account access token (JWT bearer grant) for the Drive API.
async function serviceAccountToken(env) {
  const key = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_KEY);
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) +
    '.' +
    b64u(JSON.stringify({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive', aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  const der = Uint8Array.from(atob(key.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const signingKey = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${b64u(String.fromCharCode(...new Uint8Array(sig)))}`;
  const res = await (
    await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    })
  ).json();
  if (!res.access_token) throw new Error(`Service account token failed: ${JSON.stringify(res)}`);
  return res.access_token;
}

// Adds the user as Content manager. Like the old sheet sync, never touches someone who already has that or more
// (adding a Manager again could demote them). The service account must be a Manager of the drive.
export async function addToSharedDrives(env, driveIds, email) {
  if (!driveIds.length) return;
  const headers = { Authorization: `Bearer ${await serviceAccountToken(env)}`, 'Content-Type': 'application/json' };
  await Promise.all(
    driveIds.map(async (id) => {
      const url = `https://www.googleapis.com/drive/v3/files/${id}/permissions?supportsAllDrives=true`;
      if (await hasEditAccess(url, headers, email)) return;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ type: 'user', role: 'fileOrganizer', emailAddress: email }),
      });
      if (!res.ok) console.error(`Drive ${id} add ${email} → ${res.status}: ${await res.text()}`);
    })
  );
}

async function hasEditAccess(url, headers, email) {
  let pageToken = '';
  do {
    const page = `${url}&pageSize=100&fields=nextPageToken,permissions(emailAddress,role)${pageToken && `&pageToken=${encodeURIComponent(pageToken)}`}`;
    const res = await fetch(page, { headers });
    if (!res.ok) throw new Error(`Drive list ${url} → ${res.status}: ${await res.text()}`);
    const { permissions = [], nextPageToken = '' } = await res.json();
    const mine = permissions.find((p) => p.emailAddress?.toLowerCase() === email);
    if (mine) return mine.role === 'organizer' || mine.role === 'fileOrganizer';
    pageToken = nextPageToken;
  } while (pageToken);
  return false;
}

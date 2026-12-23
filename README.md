# TCOS Discord Registration

Staff click **ลงทะเบียน** in Discord → (Discord "Authorize", first time only) → Google sign-in →
confirm page → roles + nickname applied, Shared Drive access added, orientation info shown and DM'd →
redirect back to Discord. Unknown emails get the self-registration form; a moderator approves it in a
private channel.

Everything runs on one **Cloudflare Worker** (`src/worker.js`); data lives in **Supabase**
(`supabase/migrations/`). Admins edit data in the Supabase table editor.

```
project ──< department ──< staff_dept >── staff        registration_request (self-reg, pending → approved/rejected)
```

| Who gets what | Source |
|---|---|
| Project role | `project.discord_role_id`, for every project the person was ever in |
| Core role | `project.discord_core_role_id`, if `staff_dept.is_head` or `is_board` |
| Nickname | `staff.nickname` + `#position` for each active project (`staff_dept.position`, null = no tag) |
| Drive (Content manager), Meet link, orientation date | active projects only (`end_date` empty or not passed) |

## Routes

| Route | Purpose |
|---|---|
| `GET /start` | target of the ลงทะเบียน link button |
| `GET /discord/callback`, `GET /google`, `GET /google/callback` | sign-in chain |
| `POST /confirm` | saves Discord ID, applies roles/nickname |
| `GET /not-found/filled`, `GET/POST /apply` | unknown-email flow |
| `POST /interactions` | Discord: `/register`, `/setup-register`, Approve/Reject |

## Setup

1. **Supabase**: create a project, then run `supabase/migrations/20261207000000_init.sql` in the SQL editor
   (or `supabase db push`). Copy the project URL and the **service role / secret** key.
2. **Discord Developer Portal** (existing application):
   - OAuth2 → Redirects: add `https://discord-bot.thecomingofstages.com/discord/callback`
   - Copy Application ID, Public Key, Client Secret.
   - Bot role needs **Manage Roles** + **Manage Nicknames** and must sit above every project role.
3. **Google Cloud**:
   - OAuth client → Authorized redirect URI: `https://discord-bot.thecomingofstages.com/google/callback`
   - The service account (JSON key) must be a **Manager** of every project Shared Drive; enable the Drive API.
4. **Cloudflare**: fill `[vars]` in `wrangler.toml`, then:
   ```sh
   npm install
   npx wrangler secret put DISCORD_BOT_TOKEN   # repeat for each secret listed in wrangler.toml
   ```
   Delete the old tunnel CNAME for `discord-bot.thecomingofstages.com` in Cloudflare DNS, then `npm run deploy`.
5. **Cut over**: Developer Portal → General Information → Interactions Endpoint URL =
   `https://discord-bot.thecomingofstages.com/interactions` (Discord pings it; it must deploy first).
   Then `cp .dev.vars.example .dev.vars`, fill it, and `npm run register-commands`.
   Stop the Railway service. Run `/setup-register` to post the new panel (old panel buttons still work).

Local dev: `npm run dev` (reads `.dev.vars`). Tests: `npm test`.

## Migrating data from Google Sheets (one time)

The script reads ROLES, CONFIG and BASE DATA with the **old bot's `.env`** (`SPREADSHEET_ID` +
service account) and writes `supabase/seed-from-sheets.sql` (gitignored, contains personal data).

```sh
npm run migrate          # = node --env-file=.env scripts/migrate-from-sheets.js
```

Mapping:

| Sheet | → Supabase |
|---|---|
| each ROLES role column (e.g. `2026-TWAL`, `HOUSE`) | one `project` + one department `ทั่วไป` (ids 10, 11, …) |
| CONFIG role ID / Shared Drive ID for that column | `project.discord_role_id` / `shared_drive_id` |
| CONFIG `Core Team` role ID | `project.discord_core_role_id` on every project |
| ROLES row (full name, nickname, email) | `staff` (Thai title split off, first word = first name, rest = last name) |
| non-empty cell in a role column | `staff_dept` (`position` = cell text, `"."` → null) |
| Core Team ticked | `is_board = true` on that person's memberships |
| BASE DATA Discord username / ID (matched by email) | `staff.discord_username` / `discord_id` |

Then:
1. Read the `WARN` lines (duplicate emails, missing names, Core Team without a project, projects without a role ID) and fix them in the sheet or later in Supabase.
2. Review the SQL, paste it into the Supabase SQL editor, run it (one transaction: all or nothing).
3. In the table editor: fill each project's dates, orientation time, Meet link; rename/split the `ทั่วไป` departments if needed.

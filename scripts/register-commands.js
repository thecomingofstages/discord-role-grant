// One-off: replace the guild's slash commands. Run: node --env-file=.dev.vars scripts/register-commands.js
const { DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: token } = process.env;
const MANAGE_ROLES = String(1 << 28);

const commands = [
  { name: 'register', description: 'ทีมงานใช้ command นี้เพื่อยืนยันตัวตนและรับยศใน Discord Server นี้' },
  {
    name: 'setup-register',
    description: '(Admin) Post the permanent registration button in a channel.',
    default_member_permissions: MANAGE_ROLES,
    options: [{ type: 7, name: 'channel', description: 'The channel to post the registration button in.', required: true }],
  },
];

const res = await fetch(`https://discord.com/api/v10/applications/${app}/guilds/${guild}/commands`, {
  method: 'PUT',
  headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(commands),
});
console.log(res.status, await res.text());
if (!res.ok) process.exit(1);

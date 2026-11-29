import 'dotenv/config';
import { publishVerificationPanel } from './panel.js';

const {
  DISCORD_TOKEN,
  DISCORD_CLIENT_ID,
  DISCORD_VERIFY_CHANNEL_ID,
  DISCORD_VERIFY_MESSAGE_ID,
} = process.env;

if (process.argv[2] === 'panel') {
  try {
    const panel = await publishVerificationPanel({ token: DISCORD_TOKEN, channelId: DISCORD_VERIFY_CHANNEL_ID, messageId: DISCORD_VERIFY_MESSAGE_ID });
    console.log(`[tacit-gate] verification panel message ${panel.id} in channel ${panel.channel_id}`);
    console.log(`[tacit-gate] Save DISCORD_VERIFY_MESSAGE_ID=${panel.id} in .env to update this panel next time.`);
  } catch (e) {
    console.error(`[tacit-gate] ${e.message}`);
    process.exitCode = 1;
  }
} else if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID) {
  console.error('Missing required env vars: DISCORD_TOKEN, DISCORD_CLIENT_ID');
  process.exit(1);
} else {
  // PUT replaces the app's whole command list, so every command it should keep is here. /improve, /review and the "Prepare a PR" message command start tacit-bot's code agent; the moderation commands are in worker/src/moderation.js
  // (worker/src/pr-agent.js); default_member_permissions "0" hides them from everyone but administrators until a server admin opens them up under Server Settings > Integrations.
  const commands = [{
    name: 'verify',
    description: 'Prove you hold at least 100 TAC in your wallet or Precision farm',
  }, {
    name: 'improve',
    description: 'Ask tacit-bot to try a small code change (a draft PR a person will review)',
    default_member_permissions: '0',
    dm_permission: false,
    options: [{ type: 3, name: 'text', description: 'What should change?', required: true, min_length: 12, max_length: 1500 }],
  }, {
    name: 'review',
    description: 'Ask tacit-bot to review a pull request, a commit or a file (it only reads and reports)',
    default_member_permissions: '0',
    dm_permission: false,
    options: [{ type: 3, name: 'target', description: 'A pull request number, a commit hash, or a file path', required: true, min_length: 1, max_length: 200 }],
  }, {
    // community moderation (worker/src/moderation.js): shown by default only to members who hold the matching Discord permission; the worker also checks MOD_USER_IDS / MOD_ROLE_IDS
    name: 'timeout',
    description: 'Mute a member for a while (0 minutes lifts it)',
    default_member_permissions: String(1n << 40n),
    dm_permission: false,
    options: [
      { type: 6, name: 'member', description: 'Who to mute', required: true },
      { type: 4, name: 'minutes', description: 'How long, in minutes (0 lifts a timeout, at most 10080 = 7 days)', required: true, min_value: 0, max_value: 10080 },
      { type: 3, name: 'reason', description: 'Why (goes in the audit log and the mod log)', max_length: 200 },
    ],
  }, {
    name: 'kick',
    description: 'Remove a member from the server (asks you to confirm first)',
    default_member_permissions: String(1n << 1n),
    dm_permission: false,
    options: [
      { type: 6, name: 'member', description: 'Who to remove', required: true },
      { type: 3, name: 'reason', description: 'Why (goes in the audit log and the mod log)', max_length: 200 },
    ],
  }, {
    name: 'Remove and warn',
    type: 3,   // a message command: right-click a message, Apps > Remove and warn
    default_member_permissions: String(1n << 13n),
    dm_permission: false,
  }, {
    name: 'ticket-panel',
    description: 'Post the Open a ticket button in this channel',
    default_member_permissions: String(1n << 4n),
    dm_permission: false,
  }, {
    name: 'strikes',
    description: 'See, or clear, what has been done to a member in the last 30 days',
    default_member_permissions: String(1n << 40n),
    dm_permission: false,
    options: [
      { type: 6, name: 'member', description: 'Whose strikes', required: true },
      { type: 5, name: 'clear', description: 'Clear their strikes instead of showing them' },
    ],
  }, {
    name: 'jail',
    description: 'Hold a member out of the community channels while moderators look (see /unjail)',
    default_member_permissions: String(1n << 28n),
    dm_permission: false,
    options: [
      { type: 6, name: 'member', description: 'Who to hold', required: true },
      { type: 3, name: 'reason', description: 'Why (goes in the audit log and the mod log)', max_length: 200 },
    ],
  }, {
    name: 'unjail',
    description: 'Let a jailed member back in with their roles',
    default_member_permissions: String(1n << 28n),
    dm_permission: false,
    options: [{ type: 6, name: 'member', description: 'Who to let back in', required: true }],
  }, {
    name: 'Prepare a PR',
    type: 3,   // a message command: right-click a message, Apps > Prepare a PR
    default_member_permissions: '0',
    dm_permission: false,
  }];
  const res = await fetch(`https://discord.com/api/v10/applications/${DISCORD_CLIENT_ID}/commands`, {
    method: 'PUT',
    headers: { Authorization: `Bot ${DISCORD_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  const data = await res.json();
  if (res.ok) console.log('[tacit-gate] slash commands registered:', data.map(c => `/${c.name}`).join(', '));
  else { console.error('[tacit-gate] registration failed:', data); process.exitCode = 1; }
}

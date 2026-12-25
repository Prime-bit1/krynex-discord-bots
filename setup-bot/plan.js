/**
 * Declarative plan for the KRYNEX Discord server.
 *
 * Pure data + small helpers so it can be tested without Discord. The plan is
 * applied idempotently: roles/categories/channels are matched by name (or
 * adopted from Discord's untouched default setup), permission overwrites are
 * aligned, and nothing is ever deleted.
 */
import { PermissionsBitField, ChannelType } from 'discord.js';

const P = PermissionsBitField.Flags;

/**
 * Separators between emoji and name.
 *  - Text channels: Discord strips ASCII `|` (and spaces) from channel names,
 *    so the visually identical fullwidth bar `｜` without spaces is used.
 *  - Voice channels, categories and roles: ASCII `" | "` is preserved.
 */
export const CHANNEL_SEP = '｜';
export const ROLE_SEP = ' | ';

/** `👋｜welcome` / `🔊 | General` / `👑 | Founder` → plain name. */
export function plainName(name) {
  const s = String(name || '').trim();
  const idx = s.search(/[|｜]/);
  return (idx >= 0 ? s.slice(idx + 1) : s).trim();
}

/**
 * Fuzzy lookup key used to find channels/roles created by older setup runs,
 * including the old plain names (`welcome`, `mod-logs`) and any emoji prefix
 * (`🍯→honeypot`, `👋welcome`, `🚀▏krynex-updates`).
 */
export function matchKey(name) {
  const s = plainName(name);
  return s.replace(/^[^A-Za-z0-9]+/, '').trim();
}

export function channelDisplayName(emoji, name, type) {
  if (type === ChannelType.GuildVoice) return `${emoji}${ROLE_SEP}${name}`;
  if (type === ChannelType.GuildCategory) return `${emoji}${ROLE_SEP}${name}`;
  return `${emoji}${CHANNEL_SEP}${name}`;
}

export function roleDisplayName(emoji, name) {
  return `${emoji}${ROLE_SEP}${name}`;
}

/** Every channel-applicable permission, used to write explicit ✅/❌ overwrites instead of leaving neutral "—" slots. */
export const CHANNEL_PERMISSIONS = [
  'ViewChannel', 'ManageChannels', 'ManageRoles', 'ManageWebhooks', 'ManageEvents', 'CreateInstantInvite',
  'ChangeNickname', 'ManageNicknames',
  'AddReactions', 'SendMessages', 'SendMessagesInThreads', 'SendTTSMessages', 'SendPolls',
  'UseExternalApps', 'SendVoiceMessages', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'MentionEveryone',
  'UseExternalEmojis', 'UseExternalStickers', 'ManageMessages', 'PinMessages', 'BypassSlowmode',
  'ManageThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'UseApplicationCommands',
  'Connect', 'Speak', 'Stream', 'UseVAD', 'PrioritySpeaker', 'MuteMembers', 'DeafenMembers', 'MoveMembers',
  'RequestToSpeak', 'UseEmbeddedActivities', 'UseSoundboard', 'UseExternalSounds', 'SetVoiceChannelStatus'
];

export const MEMBER_CHAT = {
  ViewChannel: true,
  SendMessages: true,
  SendMessagesInThreads: true,
  EmbedLinks: true,
  AttachFiles: true,
  AddReactions: true,
  ReadMessageHistory: true,
  UseExternalEmojis: true
};

export const READ_ONLY = {
  ViewChannel: true,
  SendMessages: false,
  SendMessagesInThreads: false,
  EmbedLinks: false,
  AttachFiles: false,
  AddReactions: true,
  ReadMessageHistory: true,
  UseExternalEmojis: true,
  CreatePublicThreads: false,
  CreatePrivateThreads: false
};

export const HIDDEN = {
  ViewChannel: false,
  SendMessages: false,
  SendMessagesInThreads: false,
  ReadMessageHistory: false
};

export const STAFF_ONLY = {
  ViewChannel: false,
  SendMessages: false,
  SendMessagesInThreads: false,
  ReadMessageHistory: false
};

export const BACKSTAGE = {
  ViewChannel: true,
  SendMessages: true,
  SendMessagesInThreads: true,
  EmbedLinks: true,
  AttachFiles: true,
  AddReactions: true,
  ReadMessageHistory: true,
  UseExternalEmojis: true,
  ManageMessages: true
};

/** Hide the channel from unverified accounts. */
export const MEMBER_READ = { ...READ_ONLY };
export const UNVERIFIED_HIDDEN = { ...HIDDEN };

const SUPPORT_READ = {
  ViewChannel: true,
  SendMessages: false,
  SendMessagesInThreads: false,
  EmbedLinks: false,
  AttachFiles: false,
  AddReactions: true,
  ReadMessageHistory: true
};

const VOICE_BASIC = {
  ViewChannel: true,
  Connect: true,
  Speak: true,
  Stream: true,
  UseVAD: true,
  ReadMessageHistory: true,
  SendMessages: false
};

const ROLE_PERMS = {
  Moderator: [
    'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads',
    'EmbedLinks', 'AttachFiles', 'AddReactions', 'ReadMessageHistory', 'UseExternalEmojis',
    'ManageMessages', 'PinMessages', 'ManageThreads', 'ManageNicknames', 'ManageWebhooks',
    'KickMembers', 'BanMembers', 'ModerateMembers', 'ViewAuditLog', 'ManageEvents',
    'MuteMembers', 'DeafenMembers', 'MoveMembers', 'MentionEveryone'
  ],
  Support: [
    'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'EmbedLinks',
    'AttachFiles', 'AddReactions', 'ReadMessageHistory', 'UseExternalEmojis',
    'ManageMessages', 'PinMessages', 'ManageThreads'
  ],
  Bots: [
    'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'EmbedLinks', 'AttachFiles',
    'ReadMessageHistory', 'AddReactions', 'UseExternalEmojis', 'ManageMessages', 'ManageThreads'
  ],
  Updates: ['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory', 'AddReactions'],
  Roblox: ['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory', 'AddReactions'],
  Member: ['ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'EmbedLinks', 'AttachFiles', 'AddReactions', 'ReadMessageHistory', 'UseExternalEmojis', 'Connect', 'Speak', 'Stream', 'UseVAD'],
  Unverified: ['ViewChannel', 'ReadMessageHistory']
};

/** Keys accepted as true/false by PermissionsBitField / overwrite helper. */
export const ROLES = [
  {
    name: 'Founder',
    emoji: '👑',
    color: 0xef4444,
    hoist: true,
    mentionable: false,
    permissions: ['Administrator'],
    note: 'Server owner team'
  },
  {
    name: 'Admin',
    emoji: '🛡️',
    color: 0xf97316,
    hoist: true,
    mentionable: false,
    permissions: ['Administrator'],
    note: 'Full server administration'
  },
  {
    name: 'Moderator',
    emoji: '🔨',
    color: 0x3b82f6,
    hoist: true,
    mentionable: true,
    permissions: ROLE_PERMS.Moderator,
    note: 'Chat and member moderation'
  },
  {
    name: 'Support',
    emoji: '🎫',
    color: 0x22d3ee,
    hoist: true,
    mentionable: true,
    permissions: ROLE_PERMS.Support,
    note: 'Ticket team'
  },
  {
    name: 'Bots',
    emoji: '🤖',
    color: 0x0ea5e9,
    hoist: true,
    mentionable: false,
    permissions: ROLE_PERMS.Bots,
    note: 'Automation accounts (assigned to the KRYNEX bots)'
  },
  {
    name: 'Updates',
    emoji: '📡',
    color: 0xa78bfa,
    hoist: false,
    mentionable: true,
    permissions: ROLE_PERMS.Updates,
    note: 'Ping for KRYNEX releases'
  },
  {
    name: 'Roblox',
    emoji: '🎮',
    color: 0x34d399,
    hoist: false,
    mentionable: true,
    permissions: ROLE_PERMS.Roblox,
    note: 'Ping for Roblox updates'
  },
  {
    name: 'Member',
    emoji: '✅',
    color: 0x8b5cf6,
    hoist: false,
    mentionable: false,
    permissions: ROLE_PERMS.Member,
    note: 'Verified members — can chat and open tickets'
  },
  {
    name: 'Unverified',
    emoji: '⏳',
    color: 0x6b7280,
    hoist: false,
    mentionable: false,
    permissions: ROLE_PERMS.Unverified,
    note: 'New members before they press Verify'
  }
];

export const TICKET_TYPES = {
  support: {
    key: 'support',
    label: 'General Support',
    channelPrefix: 'support',
    emoji: '🛠️',
    description: 'Questions about KRYNEX, the Loader, updates or errors.'
  },
  bug: {
    key: 'bug',
    label: 'Bug Reports',
    channelPrefix: 'bug',
    emoji: '🐞',
    description: 'Report a KRYNEX bug, Loader error or broken feature with steps and screenshots.'
  },
  giveaway: {
    key: 'giveaway',
    label: 'Giveaway Won',
    channelPrefix: 'giveaway',
    emoji: '🎉',
    description: 'Claim a giveaway prize — include the giveaway name and your winning message link.'
  }
};

export const DEFAULT_CATEGORY_NAMES = {
  text: ['text channels', 'textkanäle', 'textkanaler', 'salons textuels', 'canales de texto', 'canali di testo', 'tekstkanalen', 'kanały tekstowe', 'textové kanály'],
  voice: ['voice channels', 'sprachkanäle', 'röstkanaler', 'salons vocaux', 'canales de voz', 'canali vocali', 'spraakkanalen', 'kanały głosowe', 'hlasové kanály']
};

export const GENERIC_CHANNEL_NAMES = ['general', 'allgemein', 'général', 'general', 'generale', 'algemeen', 'ogólny', 'obecné'];

export const RULES = [
  { title: 'Respect everyone', text: 'No harassment, hate speech, raids, threats or doxxing.' },
  { title: 'No scams or advertising', text: 'No fake giveaways, phishing links, DM ads or unsolicited promotions.' },
  { title: 'Keep it clean', text: 'No NSFW content, gore, shock media or illegal material.' },
  { title: 'Use the right channel', text: 'Support requests and reports go into tickets — not into public chat.' },
  { title: 'No spam or bypassing', text: 'Do not spam, mass-mention, evade bans or abuse the honeypot channel.' },
  { title: 'Follow Discord ToS', text: 'Discord Terms of Service and Community Guidelines always apply.' }
];

export const HONEYPOT_NAME = 'honeypot';

function ov(target, perms) {
  return { target, perms: { ...perms } };
}

function merge(...parts) {
  return Object.assign({}, ...parts);
}

function staffOverwrites({ forVoice = false, supportCanSend = true, memberHidden = true } = {}) {
  const support = forVoice
    ? { ...VOICE_BASIC }
    : (supportCanSend ? { ...BACKSTAGE } : { ...SUPPORT_READ });
  return [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', memberHidden ? HIDDEN : (forVoice ? { ...VOICE_BASIC } : { ...READ_ONLY })),
    ov('Updates', HIDDEN),
    ov('Roblox', HIDDEN),
    ov('Bots', supportCanSend ? { ...BACKSTAGE } : { ...SUPPORT_READ }),
    ov('Support', support),
    ov('Moderator', forVoice ? { ...VOICE_BASIC } : { ...BACKSTAGE }),
    ov('Admin', forVoice ? { ...VOICE_BASIC } : { ...BACKSTAGE }),
    ov('Founder', forVoice ? { ...VOICE_BASIC } : { ...BACKSTAGE })
  ];
}

export const CATEGORY_OVERWRITES = {
  info: [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', READ_ONLY),
    ov('Updates', READ_ONLY),
    ov('Roblox', READ_ONLY),
    ov('Bots', { ...STAFF_ONLY }),
    ov('Support', { ...BACKSTAGE }),
    ov('Moderator', { ...BACKSTAGE }),
    ov('Admin', { ...BACKSTAGE }),
    ov('Founder', { ...BACKSTAGE })
  ],
  community: [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', { ...MEMBER_CHAT }),
    ov('Updates', { ...MEMBER_CHAT }),
    ov('Roblox', { ...MEMBER_CHAT }),
    ov('Bots', { ...BACKSTAGE }),
    ov('Support', { ...BACKSTAGE }),
    ov('Moderator', { ...BACKSTAGE }),
    ov('Admin', { ...BACKSTAGE }),
    ov('Founder', { ...BACKSTAGE })
  ],
  updates: [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', READ_ONLY),
    ov('Updates', { ...READ_ONLY, SendMessages: true }),
    ov('Roblox', { ...READ_ONLY, SendMessages: true }),
    ov('Bots', { ...BACKSTAGE }),
    ov('Support', { ...BACKSTAGE }),
    ov('Moderator', { ...BACKSTAGE }),
    ov('Admin', { ...BACKSTAGE }),
    ov('Founder', { ...BACKSTAGE })
  ],
  tickets: [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
    ov('Updates', HIDDEN),
    ov('Roblox', HIDDEN),
    ov('Bots', { ...BACKSTAGE }),
    ov('Support', { ...BACKSTAGE }),
    ov('Moderator', { ...BACKSTAGE }),
    ov('Admin', { ...BACKSTAGE }),
    ov('Founder', { ...BACKSTAGE })
  ],
  voice: [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', { ...VOICE_BASIC }),
    ov('Updates', { ...VOICE_BASIC }),
    ov('Roblox', { ...VOICE_BASIC }),
    ov('Bots', HIDDEN),
    ov('Support', { ...VOICE_BASIC }),
    ov('Moderator', { ...VOICE_BASIC }),
    ov('Admin', { ...VOICE_BASIC }),
    ov('Founder', { ...VOICE_BASIC })
  ],
  staff: [
    ov('@everyone', HIDDEN),
    ov('Unverified', HIDDEN),
    ov('Member', HIDDEN),
    ov('Updates', HIDDEN),
    ov('Roblox', HIDDEN),
    ov('Bots', { ...BACKSTAGE }),
    ov('Support', { ...BACKSTAGE }),
    ov('Moderator', { ...BACKSTAGE }),
    ov('Admin', { ...BACKSTAGE }),
    ov('Founder', { ...BACKSTAGE })
  ]
};

export const CATEGORY_EMOJI = {
  info: '📌',
  community: '💬',
  updates: '📡',
  tickets: '🎫',
  voice: '🔊',
  staff: '🛡️'
};

export const CHANNEL_EMOJI = {
  welcome: '👋',
  rules: '📖',
  announcements: '📢',
  verify: '✅',
  general: '💬',
  media: '🎬',
  suggestions: '💡',
  commands: '🤖',
  giveaways: '🎉',
  krynexUpdates: '🚀',
  robloxUpdates: '🎮',
  tickets: '🎫',
  ticketStaff: '📋',
  ticketLogs: '🗂️',
  voiceGeneral: '🎧',
  voiceChill: '🌙',
  voiceStaff: '🔒',
  staffChat: '💼',
  modLogs: '📜',
  honeypot: '🍯'
};

export const CATEGORIES = [
  { key: 'info', name: 'INFO', overwrites: CATEGORY_OVERWRITES.info },
  { key: 'community', name: 'COMMUNITY', overwrites: CATEGORY_OVERWRITES.community },
  { key: 'updates', name: 'UPDATES', overwrites: CATEGORY_OVERWRITES.updates },
  { key: 'tickets', name: 'TICKETS', overwrites: CATEGORY_OVERWRITES.tickets },
  { key: 'voice', name: 'VOICE', overwrites: CATEGORY_OVERWRITES.voice },
  { key: 'staff', name: 'STAFF', overwrites: CATEGORY_OVERWRITES.staff }
].map(c => ({ ...c, emoji: CATEGORY_EMOJI[c.key], name: channelDisplayName(CATEGORY_EMOJI[c.key], c.name, ChannelType.GuildCategory) }));

function buildChannels() {
  const infoBase = STAFF_ONLY; // inherited from category; only send-specific rules below
  return [
    // ── INFO ───────────────────────────────────────────────────────────
    {
      key: 'welcome', category: 'info', name: 'welcome', type: ChannelType.GuildText,
      topic: 'Welcome to KRYNEX — read the rules, verify and grab the latest build.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...READ_ONLY }),
        ov('Updates', { ...READ_ONLY }),
        ov('Roblox', { ...READ_ONLY }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'rules', category: 'info', name: 'rules', type: ChannelType.GuildText,
      topic: 'Server rules — short, clear and enforced.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...READ_ONLY, AddReactions: true }),
        ov('Updates', { ...READ_ONLY, AddReactions: true }),
        ov('Roblox', { ...READ_ONLY, AddReactions: true }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'announcements', category: 'info', name: 'announcements', type: ChannelType.GuildText,
      topic: 'Official KRYNEX announcements — Founder & Admin only can post, everyone reads.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...READ_ONLY, AddReactions: true }),
        ov('Updates', { ...READ_ONLY, AddReactions: true }),
        ov('Roblox', { ...READ_ONLY, AddReactions: true }),
        ov('Bots', { ...READ_ONLY, AddReactions: true }),
        ov('Support', { ...READ_ONLY, AddReactions: true }),
        ov('Moderator', { ...READ_ONLY, AddReactions: true }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'verify', category: 'info', name: 'verify', type: ChannelType.GuildText,
      topic: 'Press Verify to unlock the server.',
      overwrites: [
        ov('@everyone', { ...READ_ONLY, AddReactions: false }),
        ov('Unverified', { ...READ_ONLY, AddReactions: false }),
        ov('Member', { ...READ_ONLY, AddReactions: false }),
        ov('Updates', { ...READ_ONLY, AddReactions: false }),
        ov('Roblox', { ...READ_ONLY, AddReactions: false }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },

    // ── COMMUNITY ──────────────────────────────────────────────────────
    {
      key: 'general', category: 'community', name: 'general', type: ChannelType.GuildText,
      topic: 'Talk about KRYNEX, Luau, Roblox and everything around it.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...MEMBER_CHAT }),
        ov('Updates', { ...MEMBER_CHAT }),
        ov('Roblox', { ...MEMBER_CHAT }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'media', category: 'community', name: 'media', type: ChannelType.GuildText,
      topic: 'Share scripts, clips, screenshots and setups.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...MEMBER_CHAT }),
        ov('Updates', { ...MEMBER_CHAT }),
        ov('Roblox', { ...MEMBER_CHAT }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'suggestions', category: 'community', name: 'suggestions', type: ChannelType.GuildText,
      topic: 'Ideas for KRYNEX — one clear suggestion per message.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...MEMBER_CHAT }),
        ov('Updates', { ...MEMBER_CHAT }),
        ov('Roblox', { ...MEMBER_CHAT }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'commands', category: 'community', name: 'bot-commands', type: ChannelType.GuildText,
      topic: 'Bot commands, status checks and test messages.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...MEMBER_CHAT }),
        ov('Updates', { ...MEMBER_CHAT }),
        ov('Roblox', { ...MEMBER_CHAT }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'giveaways', category: 'community', name: 'giveaways', type: ChannelType.GuildText,
      topic: 'Official KRYNEX giveaways — press the button on a giveaway to enter.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...READ_ONLY, AddReactions: true }),
        ov('Updates', { ...READ_ONLY, AddReactions: true }),
        ov('Roblox', { ...READ_ONLY, AddReactions: true }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },

    // ── UPDATES ────────────────────────────────────────────────────────
    {
      key: 'krynexUpdates', category: 'updates', name: 'krynex-updates', type: ChannelType.GuildText,
      topic: 'Signed KRYNEX releases posted automatically by the Update Feed bot.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...READ_ONLY, AddReactions: true }),
        ov('Updates', { ...READ_ONLY, AddReactions: true, SendMessages: true }),
        ov('Roblox', { ...READ_ONLY, AddReactions: true }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'robloxUpdates', category: 'updates', name: 'roblox-updates', type: ChannelType.GuildText,
      topic: 'New Roblox WindowsPlayer versions posted automatically by Roblox Watch.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...READ_ONLY, AddReactions: true }),
        ov('Updates', { ...READ_ONLY, AddReactions: true }),
        ov('Roblox', { ...READ_ONLY, AddReactions: true, SendMessages: true }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },

    // ── TICKETS ────────────────────────────────────────────────────────
    {
      key: 'tickets', category: 'tickets', name: 'tickets', type: ChannelType.GuildText,
      topic: 'Open a private ticket with the KRYNEX support team.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
        ov('Updates', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
        ov('Roblox', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'ticketStaff', category: 'tickets', name: 'ticket-control', type: ChannelType.GuildText,
      topic: 'Internal ticket overview for the support team.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', HIDDEN),
        ov('Updates', HIDDEN),
        ov('Roblox', HIDDEN),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },
    {
      key: 'ticketLogs', category: 'tickets', name: 'ticket-logs', type: ChannelType.GuildText,
      topic: 'Every closed ticket transcript and ticket audit trail — sent to the opener by DM and archived here.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', HIDDEN),
        ov('Updates', HIDDEN),
        ov('Roblox', HIDDEN),
        ov('Bots', { ...BACKSTAGE }),
        ov('Support', { ...BACKSTAGE }),
        ov('Moderator', { ...BACKSTAGE }),
        ov('Admin', { ...BACKSTAGE }),
        ov('Founder', { ...BACKSTAGE })
      ]
    },

    // ── VOICE ──────────────────────────────────────────────────────────
    {
      key: 'voiceGeneral', category: 'voice', name: 'General', type: ChannelType.GuildVoice,
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...VOICE_BASIC }),
        ov('Updates', { ...VOICE_BASIC }),
        ov('Roblox', { ...VOICE_BASIC }),
        ov('Bots', HIDDEN),
        ov('Support', { ...VOICE_BASIC }),
        ov('Moderator', { ...VOICE_BASIC }),
        ov('Admin', { ...VOICE_BASIC }),
        ov('Founder', { ...VOICE_BASIC })
      ]
    },
    {
      key: 'voiceChill', category: 'voice', name: 'Chill', type: ChannelType.GuildVoice,
      userLimit: 12,
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ...VOICE_BASIC }),
        ov('Updates', { ...VOICE_BASIC }),
        ov('Roblox', { ...VOICE_BASIC }),
        ov('Bots', HIDDEN),
        ov('Support', { ...VOICE_BASIC }),
        ov('Moderator', { ...VOICE_BASIC }),
        ov('Admin', { ...VOICE_BASIC }),
        ov('Founder', { ...VOICE_BASIC })
      ]
    },
    {
      key: 'voiceStaff', category: 'voice', name: 'Staff Lounge', type: ChannelType.GuildVoice,
      overwrites: staffOverwrites({ forVoice: true, memberHidden: true })
    },

    // ── STAFF ──────────────────────────────────────────────────────────
    {
      key: 'staffChat', category: 'staff', name: 'staff-chat', type: ChannelType.GuildText,
      topic: 'Staff discussion — never share private ticket content here.',
      overwrites: staffOverwrites({ supportCanSend: true })
    },
    {
      key: 'modLogs', category: 'staff', name: 'mod-logs', type: ChannelType.GuildText,
      topic: 'Automatic logs: verifications, tickets, AutoMod alerts and honeypot catches.',
      overwrites: staffOverwrites({ supportCanSend: false })
    },
    {
      key: 'honeypot', category: 'staff', name: HONEYPOT_NAME, type: ChannelType.GuildText,
      topic: 'Do not post here. Anyone who does is automatically removed.',
      overwrites: [
        ov('@everyone', HIDDEN),
        ov('Unverified', HIDDEN),
        ov('Member', { ViewChannel: true, SendMessages: true, SendMessagesInThreads: false, EmbedLinks: true, AttachFiles: true, AddReactions: false, ReadMessageHistory: false, UseExternalEmojis: false }),
        ov('Updates', { ViewChannel: true, SendMessages: true, SendMessagesInThreads: false, EmbedLinks: true, AttachFiles: true, AddReactions: false, ReadMessageHistory: false, UseExternalEmojis: false }),
        ov('Roblox', { ViewChannel: true, SendMessages: true, SendMessagesInThreads: false, EmbedLinks: true, AttachFiles: true, AddReactions: false, ReadMessageHistory: false, UseExternalEmojis: false }),
        ov('Bots', { ViewChannel: true, SendMessages: true, SendMessagesInThreads: false, EmbedLinks: true, AttachFiles: false, AddReactions: false, ReadMessageHistory: true, UseExternalEmojis: false }),
        ov('Support', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
        ov('Moderator', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
        ov('Admin', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true }),
        ov('Founder', { ViewChannel: true, SendMessages: false, SendMessagesInThreads: false, EmbedLinks: false, AttachFiles: false, AddReactions: false, ReadMessageHistory: true })
      ]
    }
  ];
}

export const PROTECTION = {
  mentionLimit: 6,
  bannedWords: [
    'free robux generator', 'robux generator', 'nitro gift', 'steam gift', 'crypto pump',
    'raid the server', 'dox yourself', 'token grabber', 'cookie stealer'
  ],
  presets: [1, 2, 3] // profanity, sexual content, slurs
};

export function buildPlan({ inviteBots = true, botClientIds = {} } = {}) {
  const channels = buildChannels().map(c => ({
    ...c,
    emoji: CHANNEL_EMOJI[c.key] || '💠',
    name: channelDisplayName(CHANNEL_EMOJI[c.key] || '💠', c.name, c.type)
  }));
  const inviteLinks = [];
  if (inviteBots) {
    const ids = {
      'Update Feed': botClientIds.updateFeed || '',
      'Roblox Watch': botClientIds.robloxWatch || ''
    };
    for (const [label, id] of Object.entries(ids)) {
      if (!id || !/^\d{15,25}$/.test(String(id))) continue;
      inviteLinks.push({ label, clientId: String(id) });
    }
  }
  return {
    roles: ROLES.map(r => ({ ...r, displayName: roleDisplayName(r.emoji, r.name), permissions: [...r.permissions] })),
    categories: CATEGORIES.map(c => ({ ...c, overwrites: c.overwrites.map(o => ov(o.target, o.perms)) })),
    channels,
    protection: { ...PROTECTION, bannedWords: [...PROTECTION.bannedWords], presets: [...PROTECTION.presets] },
    inviteLinks,
    stats: {
      roles: ROLES.length,
      categories: CATEGORIES.length,
      channels: channels.length
    }
  };
}

/**
 * Build an OAuth2 "add to server" URL. Minimal useful permission set for the
 * announcement bots: View Channels, Send Messages, Embed Links, Attach Files,
 * Read Message History, Use External Emojis, Add Reactions.
 */
export function inviteUrl(clientId, guildId) {
  const perms = new PermissionsBitField([
    P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory,
    P.UseExternalEmojis, P.AddReactions
  ]).bitfield.toString();
  const params = new URLSearchParams({
    client_id: String(clientId),
    permissions: perms,
    scope: 'bot applications.commands'
  });
  if (guildId) params.set('guild_id', String(guildId));
  return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
}

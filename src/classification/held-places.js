/**
 * Places whose name reads like a cache, a log or a temp folder but which hold what nobody makes
 * again: a chat's work folder, a browser store, a working copy. One list for the classifier and
 * for the check before a scheduled deletion. It can only raise a label (AGENTS.md rule 4), and is
 * asked with a '/'-separated lower-case path below the home folder.
 *
 * Known from: Antigravity's settings page (conversations without a project run in a scratch
 * folder) and a user's report of its path; LevelDB's notes (its numbered `.log` holds the newest
 * entries of a database); LM Studio's older folder, as in definitions/lmstudio.json; Codex's page
 * on worktrees.
 */
const BROWSER_STORE = {
  explanation: 'Part of a browser store the app keeps: sign-ins, settings and data of its pages. Its numbered .log files are the newest entries of a database, not a log.',
  consequences: 'Removing it can sign you out of the app or lose what it has not saved elsewhere.'
};

const HELD_PLACES = [
  {
    rx: /\/\.gemini\/antigravity(?:-ide|-cli|-backup)?\/(?:scratch|playground)\//,
    explanation: 'Work Antigravity did in a conversation without a project. This may be its only copy.',
    consequences: 'Removing it loses that work; the app does not make it again.'
  },
  {
    // The caches in it are made again; the rest is the profile
    rx: /\/\.gemini\/antigravity-browser-profile\/(?!(?:.*\/)?(?:cache|code cache|gpucache|shadercache|grshadercache|dawn[a-z]*cache)\/)/,
    explanation: 'The profile of the browser Antigravity\'s agent uses, with its sign-ins.',
    consequences: 'Removing it can sign the agent out of the sites you signed in to.'
  },
  {
    rx: /\/\.cache\/lm-studio\/(?!server-logs\/)/,
    explanation: 'In LM Studio\'s own folder of older versions. It is named like a cache but holds your chats, presets, attached files and models.',
    consequences: 'Removing it can lose chats or presets that exist nowhere else.'
  },
  {
    rx: /\/\.codex\/worktrees\//,
    // One a session ran in is a project folder, with rules of its own
    unlessProject: true,
    explanation: 'In a working copy of a project that Codex made. It may hold changes that were never committed.',
    consequences: 'Removing it can lose work that exists nowhere else; remove the worktree with Git or in Codex instead.'
  },
  {
    rx: /\/local-agent-mode-sessions\//,
    explanation: 'Files of a Claude desktop session that works in its own folder, its results among them.',
    consequences: 'Removing it can lose a result of that session.'
  },
  {
    rx: /\/\.gemini\/tmp\/[^/]+\/shell_history$/,
    explanation: 'The shell commands you typed in Gemini CLI for one project.',
    consequences: 'Removing it loses that history; it is not made again.'
  },
  // A store below Library/Caches is the system's to clear, and a real cache
  { rx: /^(?!.*\/library\/caches\/).*\/(?:local storage|session storage|indexeddb|shared_proto_db|databases|leveldb|[^/]+\.leveldb)\//, ...BROWSER_STORE },
  { rx: /^(?!.*\/library\/caches\/).*\/\d{6}\.log$/, ...BROWSER_STORE },
  { rx: /^(?!.*\/library\/caches\/).*\/(?:cookies|login data(?: for account)?|web data)(?:-journal|-wal|-shm)?$/, ...BROWSER_STORE }
];

/** What a held place is, or null. */
export function heldPlace(lowerPath, { inProject = false } = {}) {
  return HELD_PLACES.find((p) => p.rx.test(lowerPath) && !(p.unlessProject && inProject)) || null;
}

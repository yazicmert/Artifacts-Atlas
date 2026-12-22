/**
 * What the folders of further AI tools hold: Zed, Warp, Kiro, Trae, Factory Droid, Amp, Auggie,
 * Kimi, Mistral Vibe, Pi, OpenClaw, Grok, OpenHands, Hermes Agent, Crush, iFlow, CodeBuddy,
 * Qoder, Junie, Letta, Qwen Code, Amazon Q, GPT4All, AnythingLLM and Cherry Studio. Part of the
 * table in known-places.js, with its rules: it explains, and can only raise a label.
 *
 * The places were found in the tools' own published packages, or in published readers of their
 * files, not in their documentation: none of them claims to be documented.
 */
const session = (key, rx, name, more = {}) => ({
  id: `${key}-session`, rx, type: 'SESSION_HISTORY', raise: 'HIGH',
  what: `What ${name} keeps of a session: the conversation and what was done in it.`,
  lose: 'You can no longer go back to that session.',
  ...more
});
/** Something the person set up or wrote: it is not made again. */
const setup = (id, rx, what, lose = 'You lose what you set up; it is not made again.') => ({ id, rx, type: 'USER_CONTENT', raise: 'PROTECTED', what, lose });
/** A sign-in, a key, or a file that may hold one. */
const secret = (id, rx, name) => ({ id, rx, type: 'USER_CONTENT', raise: 'PROTECTED', what: `A sign-in or key of ${name}, or settings that can hold one.`, lose: `You may have to sign in to ${name} again, or lose keys you entered.` });
/** Work that may exist nowhere else. */
const work = (id, rx, what, lose = 'You lose work that may exist nowhere else.') => ({ id, rx, type: 'USER_CONTENT', raise: 'HIGH', what, lose });
const worktree = (id, rx) => ({
  id, rx, type: 'USER_CONTENT', raise: 'HIGH', unlessProject: true,
  what: 'In a working copy of a project. It may hold changes that were never committed.',
  lose: 'You lose work that may exist nowhere else. Remove the worktree with Git or in the app instead.'
});
const logs = (id, rx, name) => ({ id, rx, what: `Logs of ${name}.`, lose: 'You lose those logs.' });
const again = (id, rx, what, lose = 'Nothing lasting: the app makes or downloads it again.') => ({ id, rx, what, lose });
const undo = (id, rx, name) => ({ id, rx, type: 'CHECKPOINT', raise: 'HIGH', what: `Copies of files ${name} keeps to undo its changes.`, lose: 'You can no longer undo those changes. One of these may be the only copy of an earlier version.' });

/** Claude-like folders several tools use: a folder a project, a file a session. */
const typed = (key, name) => work(`${key}-typed`, '^tmp/[^/]+/(?:shell_history|logs\\.json)$', `What you typed in ${name} for one project.`, 'You lose that history; it is not made again.');
const claudeLike = (key, name) => [
  typed(key, name),
  session(`${key}-chat`, '^tmp/[^/]+/chats/', name),
  session(key, '^projects/[^/]+/[^/]+(?:\\.jsonl$|/subagents/)', name),
  worktree(`${key}-worktree`, '^worktrees/'),
  undo(`${key}-file-history`, '^(?:file-history|history|checkpoints)/', name),
  logs(`${key}-logs`, '^(?:logs|debug)/', name)
];

const openclaw = [
  secret('openclaw-secrets', '^(?:credentials/|secrets\\.json|gateway\\.token|openclaw\\.json|agents/[^/]+/agent/(?:auth|models)[^/]*$|identity/|devices/)', 'OpenClaw'),
  session('openclaw', '^agents/[^/]+/(?:sessions/|agent/openclaw-agent\\.sqlite)', 'OpenClaw'),
  work('openclaw-workspace', '^(?:workspace[^/]*|sandboxes|canvas|media)/', 'Work OpenClaw\'s agent did, with its notes and what it remembers of you. This may be its only copy.'),
  worktree('openclaw-worktree', '^worktrees/'),
  work('openclaw-memory', '^(?:memory|wiki)/', 'What OpenClaw remembers from earlier sessions.', 'You lose that memory.'),
  work('openclaw-state', '^(?:state|cron|tasks|flows)/', 'OpenClaw\'s own state, with the runs you scheduled.', 'OpenClaw may forget what it was set to do.'),
  work('openclaw-agent', '^agents/', 'What one of OpenClaw\'s agents keeps for itself.', 'The agent may have to start over.'),
  logs('openclaw-logs', '^logs/', 'OpenClaw')
];

export const TOOL_HOME_PLACES = [
  {
    root: '/.kiro/',
    rules: [
      session('kiro', '^sessions/', 'Kiro'),
      setup('kiro-steering', '^steering/', 'Steering files: what you told Kiro about how to work.'),
      setup('kiro-specs', '^specs/', 'A spec: requirements, a design and tasks written with Kiro.', 'You lose the spec.')
    ]
  },
  {
    root: '/.warp/',
    rules: [setup('warp-setup', '^(?:themes|launch_configurations|tab_configs|workflows|skills)/', 'Something you set up in Warp: a theme, a layout or a saved workflow.')]
  },
  { root: '/.trae/', rules: [worktree('trae-worktree', '^worktrees/')] },
  { root: '/.trae-cn/', rules: [worktree('trae-worktree', '^worktrees/')] },
  {
    root: '/.factory/',
    rules: [
      session('factory', '^sessions/', 'Factory Droid'),
      secret('factory-sign-in', '^auth[^/]*$', 'Factory'),
      setup('factory-droids', '^droids/', 'Droids you defined for Factory.'),
      work('factory-artifacts', '^artifacts/', 'Results Factory Droid made in a session. This may be their only copy.'),
      worktree('factory-worktree', '^worktrees/'),
      logs('factory-logs', '^logs/', 'Factory Droid')
    ]
  },
  {
    root: '/.augment/',
    rules: [
      session('augment', '^sessions/', 'Auggie'),
      secret('augment-sign-in', '^session\\.json$', 'Augment'),
      worktree('augment-worktree', '^worktrees/'),
      undo('augment-files', '^(?:vfs|checkpoints)/', 'Auggie')
    ]
  },
  {
    root: '/.kimi/',
    rules: [
      session('kimi', '^sessions/', 'Kimi'),
      secret('kimi-sign-in', '^credentials/', 'Kimi'),
      work('kimi-plans', '^plans/', 'A plan Kimi wrote.', 'You lose the text of that plan.'),
      work('kimi-typed', '^user-history/', 'What you typed in Kimi.', 'You lose that history; it is not made again.'),
      logs('kimi-logs', '^logs/', 'Kimi')
    ]
  },
  { root: '/.kimi-code/', rules: [session('kimi-code', '^sessions/', 'Kimi Code'), secret('kimi-code-sign-in', '^credentials/', 'Kimi Code'), logs('kimi-code-logs', '^logs/', 'Kimi Code')] },
  {
    root: '/.vibe/',
    rules: [
      session('vibe', '^logs/session/', 'Mistral Vibe', { what: 'The record of a session in Mistral Vibe. It sits in a folder named logs, but it is the conversation itself.' }),
      secret('vibe-sign-in', '^(?:auth_mechanism\\.json|oidc_tokens[^/]*|mcp_oauth_tokens\\.json|\\.env)$', 'Mistral Vibe'),
      work('vibe-typed', '^vibehistory$', 'What you typed in Mistral Vibe.', 'You lose that history; it is not made again.'),
      worktree('vibe-worktree', '^worktrees/'),
      work('vibe-scratch', '^scratch/', 'Work Mistral Vibe did without a project. This may be its only copy.'),
      logs('vibe-logs', '^logs/', 'Mistral Vibe')
    ]
  },
  {
    root: '/.pi/',
    rules: [
      session('pi', '^agent/sessions/', 'Pi'),
      setup('pi-setup', '^agent/(?:skills|prompts|themes)/|^agent/[^/]+\\.(?:md|json)$', 'What you set up in Pi: settings, models, prompts, skills or themes.'),
      work('pi-extensions', '^agent/(?:extensions|git|npm)/', 'An extension you installed in Pi.', 'You would have to install it again.')
    ]
  },
  { root: '/.openclaw/', rules: openclaw },
  { root: '/.clawdbot/', rules: openclaw },
  { root: '/.moltbot/', rules: openclaw },
  { root: '/.moldbot/', rules: openclaw },
  { root: '/.grok/', rules: [session('grok', '^sessions/', 'Grok'), worktree('grok-worktree', '^worktrees/'), logs('grok-logs', '^logs/', 'Grok')] },
  {
    root: '/.openhands/',
    rules: [
      session('openhands', '^(?:v1_)?conversations/', 'OpenHands'),
      secret('openhands-settings', '^(?:agent_settings|settings|secrets)\\.json$', 'OpenHands'),
      work('openhands-workspace', '^workspaces?/', 'Work OpenHands did in its own workspace. This may be its only copy.')
    ]
  },
  {
    root: '/.hermes/',
    rules: [
      session('hermes', '^(?:profiles/[^/]+/)?(?:state\\.db(?:-wal|-shm)?$|sessions/)', 'Hermes Agent', { what: 'The conversations you had with Hermes Agent.' }),
      setup('hermes-memory', '^(?:profiles/[^/]+/)?(?:memories|skills)/', 'What Hermes Agent remembers, or a skill it learned or you added.'),
      logs('hermes-logs', '^(?:profiles/[^/]+/)?logs/', 'Hermes Agent')
    ]
  },
  { root: '/.iflow/', rules: claudeLike('iflow', 'iFlow') },
  { root: '/.codebuddy/', rules: claudeLike('codebuddy', 'CodeBuddy') },
  { root: '/.qoder/', rules: claudeLike('qoder', 'Qoder') },
  { root: '/.qoder-cn/', rules: claudeLike('qoder', 'Qoder') },
  {
    root: '/.qwen/',
    rules: [
      session('qwen', '^(?:projects|tmp)/[^/]+/chats/', 'Qwen Code'),
      undo('qwen-history', '^(?:history|tmp/[^/]+/checkpoints)/', 'Qwen Code'),
      typed('qwen', 'Qwen Code')
    ]
  },
  { root: '/.junie/', rules: [session('junie', '^sessions?/', 'Junie'), logs('junie-logs', '^logs/', 'Junie')] },
  { root: '/.letta/', rules: [work('letta-data', '^(?!logs/|cache/)', 'What Letta keeps: agents, their memory and conversations.', 'You lose what your agents remember.')] },
  {
    root: '/.local/state/warp-terminal/',
    rules: [{ id: 'warp-database', rx: '^warp\\.sqlite(?:-wal|-shm)?$', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'Warp\'s database: the history of your terminal and your conversations with its agent.', lose: 'You lose your terminal history and those conversations.' }]
  },
  {
    root: '/library/group containers/2bby89mbsn.dev.warp/',
    rules: [{ id: 'warp-database', rx: '/warp\\.sqlite(?:-wal|-shm)?$', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'Warp\'s database: the history of your terminal and your conversations with its agent.', lose: 'You lose your terminal history and those conversations.' }]
  },
  { root: '/.aider/', rules: [again('aider-caches', '^caches/', 'Lists of models and their prices Aider downloaded.')] }
];

/** Folders below the place a system keeps application data (Application Support, AppData, .local/share). */
export const TOOL_APP_DATA_PLACES = [
  {
    root: 'zed/',
    rules: [
      session('zed', '^threads/', 'Zed', { what: 'Zed\'s database of your conversations with its agent.', lose: 'You lose those conversations.' }),
      work('zed-conversations', '^(?:conversations|prompts|embeddings)/', 'A conversation or prompt you saved in Zed.', 'You lose it; it is not made again.'),
      // Zed keeps which files were open, and text not saved yet, in its database
      work('zed-database', '^db/', 'Zed\'s own database: your open windows, and text you have not saved yet.', 'You can lose text you never saved.'),
      work('zed-extensions', '^(?:extensions|external_agents)/', 'An extension or agent you installed in Zed.', 'You would have to install it again.'),
      again('zed-languages', '^(?:languages|node|copilot|supermaven|prettier|remote_servers|debug_adapters|hang_traces)/', 'A language server or helper program Zed downloaded.')
    ]
  },
  {
    root: 'warp/',
    rules: [{ id: 'warp-database', rx: '/warp\\.sqlite(?:-wal|-shm)?$', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'Warp\'s database: the history of your terminal and your conversations with its agent.', lose: 'You lose your terminal history and those conversations.' }]
  },
  {
    root: 'kiro/',
    rules: [session('kiro-editor', '^user/globalstorage/kiro\\.kiroagent/', 'Kiro', { what: 'What Kiro\'s agent keeps of its sessions: conversations, steps and copies of files.' })]
  },
  { root: 'kiro-cli/', rules: [secret('kiro-cli-database', '^data\\.sqlite3(?:-wal|-shm)?$', 'Kiro\'s command line')] },
  { root: 'amazon-q/', rules: [secret('amazonq-database', '^data\\.sqlite3(?:-wal|-shm)?$', 'Amazon Q')] },
  {
    root: 'amp/',
    rules: [
      session('amp', '^(?:threads|threads-[^/]*)/', 'Amp'),
      secret('amp-sign-in', '^(?:secrets|settings)\\.jsonc?$', 'Amp'),
      work('amp-typed', '^history\\.jsonl$', 'What you typed in Amp.', 'You lose that history; it is not made again.'),
      undo('amp-file-changes', '^file-changes/', 'Amp')
    ]
  },
  {
    root: 'hermes/',
    rules: [session('hermes', '^(?:profiles/[^/]+/)?(?:state\\.db(?:-wal|-shm)?$|sessions/)', 'Hermes Agent', { what: 'The conversations you had with Hermes Agent.' })]
  },
  {
    root: 'crush/',
    rules: [
      secret('crush-settings', '^crush\\.json$', 'Crush'),
      work('crush-projects', '^projects\\.json$', 'Crush\'s list of your projects. Each project keeps its own sessions in a .crush folder.', 'Crush forgets which projects you used it in.')
    ]
  },
  {
    root: 'nomic.ai/gpt4all/',
    rules: [
      session('gpt4all', '^[^/]+\\.chat$', 'GPT4All', { what: 'A chat in GPT4All.', lose: 'You lose that chat.' }),
      again('gpt4all-localdocs', '^localdocs_v\\d+\\.db$', 'GPT4All\'s index of your documents.', 'GPT4All has to read your documents again.')
    ]
  },
  {
    root: 'anythingllm-desktop/storage/',
    rules: [
      session('anythingllm', '^anythingllm\\.db(?:-journal|-wal|-shm)?$', 'AnythingLLM', { what: 'AnythingLLM\'s database: your workspaces, chats and settings.', lose: 'You lose your workspaces and chats.' }),
      secret('anythingllm-keys', '^(?:\\.env|comkey/)', 'AnythingLLM'),
      work('anythingllm-documents', '^(?:documents|direct-uploads|assets|plugins)/', 'Documents and tools you added to AnythingLLM.', 'You lose them from your workspaces. One may be the only copy.'),
      work('anythingllm-index', '^(?:lancedb|vector-cache)/', 'AnythingLLM\'s index of the documents you added.', 'You have to add those documents again.'),
      logs('anythingllm-logs', '^logs/', 'AnythingLLM')
    ]
  },
  {
    root: 'cherrystudio/',
    rules: [work('cherrystudio-data', '^data/', 'Files, notes and knowledge bases you added to Cherry Studio.', 'You lose them. One may be the only copy.')]
  }
];

/** What these tools keep inside a project's own folder. */
export const TOOL_ANYWHERE = [
  session('crush', '/\\.crush/crush\\.db(?:-wal|-shm)?$', 'Crush', { what: 'Crush\'s database of your sessions in this project.', lose: 'You lose those sessions.' }),
  session('aider', '/\\.aider\\.(?:chat|input|llm)\\.history(?:\\.md)?$', 'Aider', { what: 'Your conversations with Aider in this project, or what you typed there.', lose: 'You lose that history; it is not made again.' }),
  again('aider-tags', '/\\.aider\\.tags\\.cache\\.v\\d+/', 'Aider\'s index of this project.')
];

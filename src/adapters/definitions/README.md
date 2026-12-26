# Session record definitions

A definition tells Artifact Atlas where an AI app it has no adapter for keeps its
session records, and which fields hold what. It is one JSON file per app. It holds
no code; nothing in it is run.

Atlas reads definitions from two places:

- the ones that ship with the app (this folder);
- your own, in the `definitions` folder of Atlas's data folder. Open it from
  **Settings → Session records of other apps → Open Definitions Folder**.

Your definition is read at the next scan. One with the same `id` as a shipped
definition replaces it, so you can correct a shipped definition that no longer
matches your app.

## What a definition can and cannot do

- It can only narrow what is read. It reads only files inside the app's own data
  folders, the ones Atlas lists for the app. A folder anywhere else is skipped.
- Links made from it are only "likely" (inferred). They never open project folders,
  never count as a verified write and never make a file look safer to remove.
- The record file itself counts as the session's record and is never easy to remove.
- From each record Atlas takes:
  - the user's text, for Wrapped and the first prompt, shown in the window only;
  - tool calls by name, with the path, the text a write carries and a command.

  The AI's replies, tool results and any other field are never read.
- A file that does not follow the rules below is left out. Settings shows the reason.
  Each file may be at most 64 KB, and at most 50 files are read.
- A definition also applies to an app that Atlas reads by itself (Claude Code, Cursor,
  Codex), for records that app's own reader does not know, such as an extension's.
- When a definition finds files but none of them gives a session, the scan says so:
  the app may have changed how it keeps its records, and the definition needs
  updating.

## Format

```json
{
  "schema": 1,
  "id": "my-tool",
  "name": "My Tool",
  "names": ["my tool"],
  "bundleIds": ["com.example.mytool"],
  "checked": false,
  "note": "Written from My Tool's chat files on my Mac.",
  "records": [
    {
      "folder": ".mytool/sessions",
      "fileName": "^chat-[A-Za-z0-9_-]+\\.jsonl$",
      "maxDepth": 2,
      "container": "jsonl",
      "session": { "id": ["session_id", "$fileStem"], "time": ["started"] },
      "message": {
        "role": ["role"],
        "user": ["user"],
        "assistant": ["assistant"],
        "text": ["text"],
        "time": ["time"],
        "cwd": ["cwd"],
        "toolCalls": "tools",
        "toolName": ["name"],
        "toolArgs": ["input"],
        "toolFailed": { "field": "status", "values": ["error"] }
      },
      "tools": { "write": ["save_file"], "edit": ["patch_file"], "read": ["open_file"], "shell": ["run"] },
      "args": { "path": ["path"], "content": ["text"], "command": ["cmd"], "workdir": ["cwd"] }
    }
  ]
}
```

### The app it describes

Give at least one of these:

| Key | What it matches |
| --- | --- |
| `apps` | The ids of apps Atlas already knows, such as `gemini`, `windsurf` or `lmstudio`. |
| `names` | The app's name, in any case. |
| `bundleIds` | The app's bundle ID, or a prefix of it ending at a dot. |

### `records`

`records` lists one to eight kinds of record files.

| Key | Meaning |
| --- | --- |
| `folder` | A folder inside your home folder, written with `/`. No `..`, no leading `/`, no drive letter. |
| `folders` | Instead of `folder`: one to six folders, for an app that keeps its records in a different place on each system or version. Those that are not there are skipped. |
| `base` | Where `folder` starts. `home` (the default) is your home folder. `appData` is each of the app's own data folders, the ones Atlas lists for it, such as `~/Library/Application Support/Code` on a Mac, `%APPDATA%\Code` on Windows or `~/.config/Code` on Linux. Use it for an extension, whose records sit inside the editor it runs in: `"base": "appData", "folder": "User/globalStorage/publisher.extension/tasks"`, with `apps` naming the editors. |
| `fileName` | A pattern for the file names to read, at most 200 characters. A group that repeats something or has alternatives cannot itself be repeated (`(a+)+`), since such a pattern can take very long. |
| `dirName` | A pattern for the name of the folder directly around the file, when the app keeps other files beside its conversations. Optional. |
| `maxDepth` | How many folders deep to look below `folder`. From 0 to 8; the default is 3. |
| `container` | `jsonl`: one record per line. `json`: one file holding a list of messages. `opaque`: a file Atlas never opens (see below). `reader`: a format Atlas reads in its own code, named by `reader` (see below). |
| `messages` | For `json` only. The field holding the list of messages. If it is not set, Atlas uses the file itself when it is a list, or its `messages` field. |
| `replacedBy` | An extension such as `.jsonl`. A file is skipped when a file with the same name and this extension sits beside it, for an app that moved its older files to a new format. |
| `log` | For `jsonl` only. The file is a log of changes; see below. |
| `companions` | A pattern for files the app keeps beside a session's record that are no session of their own, such as a second copy of the conversation. They are never read. |

### `opaque` files

Some apps keep each conversation in a file that cannot be read, such as an encrypted
or binary file. With `"container": "opaque"`:

- Atlas never opens the file.
- One file is one session. Its ID is the file name without its extension, so `session`
  must be `{ "id": ["$fileStem"] }`, or the name of the folder it is in with
  `{ "id": ["$dirName"] }`. Its dates are the file's dates.
- `messages`, `log`, `message`, `tools` and `args` are not allowed.
- Files of the app whose path holds that ID (such as `brain/<id>/plan.md`) are shown
  as likely belonging to the session.
- When two folders hold a file with the same ID, the first record kind's file is the
  session's record and the other counts as a copy.

### `reader`

Some formats cannot be described field by field: a database that holds many sessions,
or a log of changes to one object. Atlas reads some of them in its own code
(`src/adapters/record-readers.js` and `record-readers-tools.js`), and a definition can name one with
`"container": "reader"` and `"reader": "<name>"`. The definition then says only where
the files are (`folder` or `folders`, `base`, `fileName`, `dirName`, `maxDepth`, `replacedBy`,
`companions`);
`session`, `message`, `messages`, `log`, `tools` and `args` are not allowed.

| `reader` | Reads |
| --- | --- |
| `opencode-db` | OpenCode's database (`opencode.db`) and Kilo Code 7's (`kilo.db`): its 2.x and 1.x tables, each session once. One file holds many sessions. |
| `goose-db` | Goose's `sessions.db`. One file holds many sessions. |
| `goose-jsonl` | Goose's older `<id>.jsonl` session files. |
| `vscode-chat` | VS Code's chat sessions, where GitHub Copilot Chat works: `<id>.json` and the `<id>.jsonl` change log. |
| `antigravity-transcript` | Antigravity's transcript of a conversation, `brain/<id>/.system_generated/logs/transcript_full.jsonl` or `transcript.jsonl`. |
| `zed-threads` | Zed's agent threads, `threads.db`. One file holds many sessions. |
| `warp-db` | Warp's `warp.sqlite`: what you asked its agent and the commands the agent ran. Your own terminal commands and all output are never read. One file holds many sessions. |
| `kiro-cli` | Kiro's command line: `<id>.jsonl` with `<id>.json` beside it. |
| `kiro-editor` | Kiro's editor: `messages.jsonl` with `session.json` beside it. |
| `droid-jsonl` | Factory Droid's `<id>.jsonl` with `<id>.settings.json` beside it. |
| `pi-jsonl` | Pi's session files, and OpenClaw's older ones. |
| `openclaw-db` | An OpenClaw agent's `openclaw-agent.sqlite`. One file holds many sessions. |
| `kimi-wire` | Kimi CLI's `wire.jsonl`; the project's folder comes from `~/.kimi/kimi.json`. |
| `kimi-code` | Kimi Code's `agents/main/wire.jsonl` with the session's `state.json`. |
| `vibe-jsonl` | Mistral Vibe's `messages.jsonl` with `meta.json` beside it. |
| `grok-updates` | Grok's `updates.jsonl` with `summary.json` beside it. |
| `openhands-events` | An OpenHands conversation: `base_state.json` and the files in `events/`. |
| `auggie-json` | Auggie's `<id>.json`. |
| `codebuddy-jsonl` | CodeBuddy's `<id>.jsonl`. |
| `hermes-db` | Hermes Agent's `state.db`. One file holds many sessions. |
| `ollama-db` | The chats of Ollama's own window, `db.sqlite`. One file holds many sessions. |

A database is opened read-only. Only the fields a reader names are taken from it (the
person's text, tool names and the arguments Atlas keeps, times, token counts), so the
AI's text, its thinking and tool results never leave the database. Where a row can only
be read whole (Zed's packed threads, OpenClaw's event lines), it is read in memory, like
a line of a log, and only these fields are taken from it. A session found
both in a database and in an older file the app imported and left beside it is one
session.

### `log`

Some apps write a session as a log. A line adds a message, writes it again, or
undoes earlier lines. With `log`, Atlas applies the lines in order, as the app
does, and reads only the messages that are left.

| Key | Meaning |
| --- | --- |
| `log.messageId` | Fields that hold a message's ID. A line with an ID adds that message. A later line with the same ID replaces it. |
| `log.rewindTo` | The field of a line that rewinds: the message it names, and every message after it, are removed. |
| `log.patch` | The field of a line that patches. It holds an object: an ID and fields to change, `updates` (a list of such objects), `removeIds` and `orderIds`. A patch never changes tool calls. |
| `log.set` | The field of a line that changes the session's details. A `messages` list inside it replaces all messages. |

Any other line adds to the session's details. `session.id` and `session.time` are
read from those details.

### `session`

| Key | Meaning |
| --- | --- |
| `session.id` | Fields that hold the session ID, tried in order. `$fileStem` means the file name without its extension; `$dirName` the name of the folder the file is in, for an app that keeps each session in a folder of its own (`tasks/<id>/history.json`). |
| `session.time` | Fields that hold the session's start time. |
| `session.folder` | Fields that hold the project folder the session was started in: a path or a `file://` address. In a `jsonl` file it can stand in a line of its own. Relative paths of the tool calls are read from there, and Wrapped names the project by it. Atlas never scans a folder because a record names it. |
| `session.folderFile` | For an app that keeps that folder in a small file beside the record: `{ "path": …, "folder": [...], "id": [...] }`. `path` is one of `history_item.json`, `$dirName.json`, `../.project_root` or `../../state/taskHistory.json`, and never leaves the folder the records are in. `folder` are the fields with the folder (left out when the file holds only the path); `id` the field with the session's ID, when the file is a list of sessions. |

### `message`

| Key | Meaning |
| --- | --- |
| `role` | Fields that say who wrote a message. |
| `user`, `assistant` | The values of `role` that mean the user and the AI. |
| `textTags` | Up to six tag names. The person's text is then only what those tags hold in a user message (`<task>…</task>`, `<user_input mode="act">…</user_input>`), for an app that wraps it in its own text (environment details, tool results written as text). A message with none of them gives no prompt. |
| `skip` | Up to eight fields that leave a message out: a field name leaves it out when the field is set at all, and `{ "field": …, "values": [...] }` when it holds one of those values. For messages that carry the user's role but are not the person's (an automatic follow-up, an injected message, another agent's or a subagent's). |
| `text` | Fields that hold the user's text. |
| `time` | Fields that hold the message's time. |
| `cwd` | Fields that hold the folder the message ran in. |
| `model` | Fields of an AI message that hold the model's name. |
| `usage` | Token counts of an AI message: `input`, `output` and `cacheRead`, each a list of fields that are added up. Set `inputHoldsCacheRead` to `true` when the input count already includes the cached tokens. |
| `toolCalls` | The field holding a message's list of tool calls. |
| `toolName`, `toolArgs` | The fields of a tool call that hold its name and its arguments. |
| `reply`, `thinking` | Fields of an AI message that hold what the AI wrote and its thinking: a text, or a list of parts. Read only for the one prompt you open in the Network view, shown there and kept nowhere. |
| `toolFailed` | A field of a tool call, and the values that mean it failed. |
| `toolId` | The field of a tool call that holds its ID. |
| `toolResult` | For an app that writes a result apart from its call: `{ "in": …, "id": …, "field": …, "values": [...] }`. `in` is the message's list with the results (left out when the message itself is the result), `id` the field with the call's ID, `field` and `values` what means the call failed (`true` and `false` are written as text). Nothing else of a result is read. |

### `tools` and `args`

`tools` lists the app's own tool names that write a file, edit one, read one or
run a command. A tool that is not listed keeps its name and loses its arguments.

`args` lists the argument names that hold a path, the text written, a command and
its folder. Common names are already known.

### Field names and times

A field name may be a dotted path, such as `payload.cwd`. Times may be ISO dates,
or numbers of seconds or milliseconds.

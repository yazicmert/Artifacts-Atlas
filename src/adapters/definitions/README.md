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
| `fileName` | A pattern for the file names to read, at most 200 characters. |
| `maxDepth` | How many folders deep to look below `folder`. From 0 to 8; the default is 3. |
| `container` | `jsonl`: one record per line. `json`: one file holding a list of messages. |
| `messages` | For `json` only. The field holding the list of messages. If it is not set, Atlas uses the file itself when it is a list, or its `messages` field. |

### `session`

| Key | Meaning |
| --- | --- |
| `session.id` | Fields that hold the session ID, tried in order. `$fileStem` means the file name without its extension. |
| `session.time` | Fields that hold the session's start time. |

### `message`

| Key | Meaning |
| --- | --- |
| `role` | Fields that say who wrote a message. |
| `user`, `assistant` | The values of `role` that mean the user and the AI. |
| `text` | Fields that hold the user's text. |
| `time` | Fields that hold the message's time. |
| `cwd` | Fields that hold the folder the message ran in. |
| `toolCalls` | The field holding a message's list of tool calls. |
| `toolName`, `toolArgs` | The fields of a tool call that hold its name and its arguments. |
| `toolFailed` | A field of a tool call, and the values that mean it failed. |

### `tools` and `args`

`tools` lists the app's own tool names that write a file, edit one, read one or
run a command. A tool that is not listed keeps its name and loses its arguments.

`args` lists the argument names that hold a path, the text written, a command and
its folder. Common names are already known.

### Field names and times

A field name may be a dotted path, such as `payload.cwd`. Times may be ISO dates,
or numbers of seconds or milliseconds.

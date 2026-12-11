#!/bin/sh
# Builds the Linux home the WSL test reads (tests/wsl.test.js, WSL7; CI builds it in the WSL job of macos-build.yml): a Claude Code folder with
# one session that wrote a file in a project, a Codex rollout that patched two, links inside and
# outside the home, a hardlink, a large and a sparse file, and many small files. Run as root
# inside a test distribution (CI imports one); the home's user is `dev`.
set -e
id dev >/dev/null 2>&1 || adduser -D dev
H=/home/dev
mkdir -p "$H/app" "$H/.ssh" "$H/.claude/projects/-home-dev-app" "$H/.claude/todos" "$H/.codex/sessions/2026/12/10"
printf 'console.log(1)\n' > "$H/app/x.js"
printf 'export {}\n' > "$H/app/y.js"
printf 'hello from wsl\n' > "$H/note.txt"
ln -f "$H/note.txt" "$H/hard.txt"
ln -sf "$H/note.txt" "$H/link-inside"
ln -sf /etc/passwd "$H/link-etc"
ln -sfn "$H/app" "$H/dir-link"
dd if=/dev/zero of="$H/big.bin" bs=1024 count=2048 2>/dev/null
truncate -s 10M "$H/sparse.bin"
S=11111111-2222-3333-4444-555555555555
cat > "$H/.claude/projects/-home-dev-app/$S.jsonl" <<JSONL
{"type":"user","sessionId":"$S","cwd":"/home/dev/app","timestamp":"2026-12-10T10:00:00.000Z","uuid":"u1","message":{"role":"user","content":"make x.js"}}
{"type":"assistant","sessionId":"$S","cwd":"/home/dev/app","timestamp":"2026-12-10T10:00:05.000Z","uuid":"a1","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Write","input":{"file_path":"/home/dev/app/x.js","content":"console.log(1)\n"}}]}}
JSONL
C=66666666-7777-8888-9999-000000000000
cat > "$H/.codex/sessions/2026/12/10/rollout-2026-12-10T11-00-00-$C.jsonl" <<JSONL
{"timestamp":"2026-12-10T11:00:00.000Z","type":"session_meta","payload":{"id":"$C","cwd":"/home/dev/app","timestamp":"2026-12-10T11:00:00.000Z"}}
{"timestamp":"2026-12-10T11:00:05.000Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Begin Patch\n*** Add File: /home/dev/app/y.js\n+export {}\n*** Update File: x.js\n@@\n-console.log(1)\n+console.log(2)\n*** End Patch"}}
JSONL
i=0
while [ $i -lt 500 ]; do printf '[]' > "$H/.claude/todos/$S-agent-$i.json"; i=$((i+1)); done
chown -R dev:dev "$H"
ls -la "$H"

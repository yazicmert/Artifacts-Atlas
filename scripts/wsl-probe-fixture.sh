#!/bin/sh
# Builds the Linux home the WSL probe reads (scripts/probe-wsl.mjs): a Claude Code folder with
# one session that wrote a file in a project, links inside and outside the home, a hardlink, a
# large and a sparse file, and many small files to time a walk. Run inside the probe distribution.
set -e
id dev >/dev/null 2>&1 || adduser -D dev
H=/home/dev
mkdir -p "$H/app" "$H/.ssh" "$H/.claude/projects/-home-dev-app" "$H/.claude/todos" "$H/.codex/sessions/2026/12/10"
printf 'console.log(1)\n' > "$H/app/x.js"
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
i=0
while [ $i -lt 500 ]; do printf '[]' > "$H/.claude/todos/$S-agent-$i.json"; i=$((i+1)); done
chown -R dev:dev "$H"
ls -la "$H"

// What a shell command's text tells: the paths it clearly writes or reads, whether it tests,
// builds or checks, and whether Git put files in place. The text is read in memory and only
// these leave src/provenance/shell/; it is never stored or returned (AGENTS.md rules 3 and 6).

export { codexShellCommand, codexShellPatch, CODEX_SHELL_TOOLS } from './shell/codex-calls.js';
export { gitPlaces, shellMovesVersions } from './shell/git.js';
export { shellCommandKinds, shellCommandRuns } from './shell/kinds.js';
export { shellOutputPaths, shellOutputs } from './shell/outputs.js';
export { shellFileReads, shellMarkdownReads } from './shell/reads.js';
export { isPowerShellTool, plainPowerShell, windowsPathOf } from './shell/windows.js';

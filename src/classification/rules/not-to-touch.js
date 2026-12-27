/** What must never be removed: version control, keys and passwords, configuration. */
import { ArtifactType, RiskCategory } from '../../models/entities.js';
import { CLAUDE_JSON_COPY } from '../../discovery/claude-config.js';
import { label } from '../labels.js';
import { isCredential } from '../secret-names.js';

const { USER_CONTENT, CHECKPOINT } = ArtifactType;
const { PROTECTED } = RiskCategory;

/**
 * The Git repositories Cline, Roo Code and Kilo Code keep to roll a task back. They are not the
 * user's, but one file of a repository cannot go without breaking it.
 */
export function checkpointRepository({ editorKind, path }) {
  if (editorKind !== 'checkpoint' || !path.includes('/.git')) return null;
  return label(CHECKPOINT, PROTECTED,
    'Part of a Git repository an AI extension keeps in its own storage to roll your files back to an earlier point of a task. Delete the task in the extension to remove it as a whole.',
    'Removing single files breaks the checkpoints of every task that shares this repository.');
}

/** Git's own files, but not those of a package a build fetched into a job's temp folder (made-by-app.js). */
export function gitMetadata({ path, name, jobTemp }) {
  if (jobTemp?.dependency || !(path.includes('/.git/') || name === '.git' || name === '.gitignore')) return null;
  return label(USER_CONTENT, PROTECTED,
    'Protected Git repository metadata or version-control configuration. Never eligible for automated cleanup.',
    'Deleting Git objects or refs will corrupt repository history and uncommitted state.');
}

export function credentials({ path }) {
  if (!isCredential(path)) return null;
  return label(USER_CONTENT, PROTECTED,
    'Credential, environment secret, or cryptographic key material detected by path and naming policy.',
    'Removing credentials can break authentication or permanently lose cryptographic keys.');
}

/** Copies Claude Code leaves of ~/.claude.json hold the same keys and account details as the file itself. */
export function claudeSettingsCopy({ file }) {
  if (!CLAUDE_JSON_COPY.test(file.name)) return null;
  return label(USER_CONTENT, PROTECTED,
    'A copy Claude Code made of its settings file (.claude.json): it can hold MCP server keys and your account details.',
    'Removing it loses that copy of your settings and of the keys in it.');
}

const CONFIG_NAMES = new Set([
  // AI tools' own settings and sign-in state
  '.claude.json', 'settings.local.json', 'claude_desktop_config.json', 'config.toml', 'mcp.json', '.mcp.json',
  'settings.json', 'config.json', 'workspace.json',
  // Projects
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.json', 'cargo.toml', 'cargo.lock',
  'package.swift', 'pyproject.toml', 'requirements.txt', 'makefile', 'dockerfile'
]);

export function configuration({ name }) {
  if (!CONFIG_NAMES.has(name)) return null;
  return label(USER_CONTENT, PROTECTED,
    'Project or application configuration manifest required for builds, dependencies, or workspace state.',
    'Removing configuration files breaks workspace resolution or resets user preferences.');
}

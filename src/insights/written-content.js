/**
 * What a write or edit tool call put into a file, for Wrapped (AGENTS.md rule 6): the file's
 * language (from its name), how many lines the call wrote, and for a Markdown file the shape of
 * what was written (headings, list items, tables, code blocks, links) and the headings' text.
 *
 * The text a tool call carries is looked at in memory only. Numbers and paths may be kept;
 * heading text is display-only and goes to the local window with the Wrapped response.
 */
import { cutText } from '../provenance/cut-text.js';
import path from 'node:path';

/** Extension (lower case, with the dot) or file name → language. */
const LANGUAGE_BY_EXTENSION = new Map(
  Object.entries({
    TypeScript: ['.ts', '.tsx', '.mts', '.cts'],
    JavaScript: ['.js', '.jsx', '.mjs', '.cjs'],
    Python: ['.py', '.pyi', '.ipynb'],
    Swift: ['.swift'],
    Rust: ['.rs'],
    Go: ['.go'],
    Java: ['.java'],
    Kotlin: ['.kt', '.kts'],
    'C#': ['.cs'],
    'C/C++': ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.m', '.mm'],
    Ruby: ['.rb'],
    PHP: ['.php'],
    Dart: ['.dart'],
    Lua: ['.lua'],
    Elixir: ['.ex', '.exs'],
    Scala: ['.scala'],
    R: ['.r'],
    Julia: ['.jl'],
    Zig: ['.zig'],
    SQL: ['.sql'],
    Shell: ['.sh', '.bash', '.zsh', '.fish'],
    PowerShell: ['.ps1', '.psm1'],
    HTML: ['.html', '.htm'],
    CSS: ['.css', '.scss', '.sass', '.less'],
    Vue: ['.vue'],
    Svelte: ['.svelte'],
    Markdown: ['.md', '.mdx', '.mdc', '.markdown'],
    JSON: ['.json', '.jsonc', '.json5'],
    YAML: ['.yml', '.yaml'],
    TOML: ['.toml'],
    XML: ['.xml', '.plist'],
    Text: ['.txt'],
    CSV: ['.csv', '.tsv']
  }).flatMap(([language, exts]) => exts.map((ext) => [ext, language]))
);

const LANGUAGE_BY_NAME = new Map([
  ['dockerfile', 'Docker'],
  ['makefile', 'Make'],
  ['gemfile', 'Ruby'],
  ['rakefile', 'Ruby'],
  ['podfile', 'Ruby'],
  ['package.swift', 'Swift']
]);

export const MARKDOWN = 'Markdown';

export function languageOf(filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase();
  if (LANGUAGE_BY_NAME.has(base)) return LANGUAGE_BY_NAME.get(base);
  return LANGUAGE_BY_EXTENSION.get(path.extname(base)) || 'Other';
}

/** What kind of Markdown document a path is, from its name and folder only. */
export function markdownKindOf(filePath) {
  const p = String(filePath || '').replace(/\\/g, '/');
  const base = path.posix.basename(p).toLowerCase();
  const dirs = p.toLowerCase().split('/').slice(0, -1);
  if (base === 'skill.md' || dirs.includes('skills')) return 'Skills';
  if (['claude.md', 'agents.md', 'gemini.md', '.cursorrules', 'copilot-instructions.md'].includes(base) || dirs.includes('rules')) return 'Agent instructions';
  if (base.startsWith('readme')) return 'README';
  if (base.startsWith('changelog') || base.startsWith('release') || base === 'history.md') return 'Changelog';
  if (dirs.some((d) => ['plans', 'plan', 'notes', 'todo', 'tasks', 'specs', 'spec', 'design', 'adr', 'rfcs'].includes(d)) || /^(plan|todo|notes?|spec|design|roadmap)\b/.test(base)) return 'Plans & notes';
  if (dirs.some((d) => d === 'docs' || d === 'doc' || d === 'documentation' || d === 'guides') || /^(architecture|contributing|guide|faq|security)\b/.test(base)) return 'Docs';
  return 'Other Markdown';
}

export function countLines(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  let n = 1;
  let i = -1;
  while ((i = text.indexOf('\n', i + 1)) !== -1) n += 1;
  return text.endsWith('\n') ? n - 1 : n;
}

const MAX_HEADINGS_PER_WRITE = 24;
const MAX_HEADING_CHARS = 80;

/**
 * The shape of Markdown text: counts by element and the headings' text (cut short, without
 * links or emphasis marks). Lines inside fenced code blocks are not read as Markdown.
 */
export function markdownShape(text) {
  const counts = { headings: 0, listItems: 0, tasks: 0, tableRows: 0, codeBlocks: 0, links: 0, paragraphs: 0 };
  const headings = [];
  if (typeof text !== 'string' || !text) return { counts, headings };
  let inFence = false;
  let inParagraph = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      if (!inFence) counts.codeBlocks += 1;
      inFence = !inFence;
      inParagraph = false;
      continue;
    }
    if (inFence) continue;
    if (!line.trim()) {
      inParagraph = false;
      continue;
    }
    counts.links += (line.match(/\]\([^)\s]+\)|<https?:\/\/[^>\s]+>/g) || []).length;
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      counts.headings += 1;
      inParagraph = false;
      if (headings.length < MAX_HEADINGS_PER_WRITE) {
        const clean = cutText(heading[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim(), MAX_HEADING_CHARS);
        if (clean) headings.push(clean);
      }
      continue;
    }
    if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(line)) {
      counts.tasks += 1;
      inParagraph = false;
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      counts.listItems += 1;
      inParagraph = false;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (!/^\s*\|[\s:|-]+\|\s*$/.test(line)) counts.tableRows += 1;
      inParagraph = false;
      continue;
    }
    if (!inParagraph) counts.paragraphs += 1;
    inParagraph = true;
  }
  return { counts, headings };
}

function str(v) {
  return typeof v === 'string' ? v : null;
}

/** The new text a tool call writes, for each file it names (`targets` are already resolved). */
function newTextByTarget(name, input, targets) {
  const lower = String(name || '').toLowerCase();
  if (!input || typeof input !== 'object' || targets.length === 0) return [];
  // Codex apply_patch: the lines a patch adds, per file it names
  const patch = str(input.input) ?? str(input.patch);
  if (lower === 'apply_patch' || (patch && /^\*\*\* Begin Patch/m.test(patch))) {
    if (!patch) return [];
    const out = [];
    let current = null;
    for (const line of patch.split('\n')) {
      const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
      if (header) {
        current = { name: header[2].trim(), lines: [] };
        out.push(current);
        continue;
      }
      const moved = current && !current.lines.length ? /^\*\*\* Move to: (.+)$/.exec(line) : null;
      if (moved) current.name = moved[1].trim();
      if (current && line.startsWith('+') && !line.startsWith('+++')) current.lines.push(line.slice(1));
    }
    return out
      .map((part) => ({
        target: targets.find((t) => t === part.name || t.endsWith(path.sep + path.normalize(part.name))) || null,
        text: part.lines.join('\n') + (part.lines.length ? '\n' : '')
      }))
      .filter((x) => x.target);
  }
  const target = targets[0];
  if (Array.isArray(input.edits)) {
    return [{ target, text: input.edits.map((e) => (e && (str(e.new_string) ?? str(e.newText))) || '').filter(Boolean).join('\n') }];
  }
  const text =
    str(input.content) ??
    str(input.file_text) ??
    str(input.contents) ??
    str(input.new_string) ??
    str(input.new_str) ??
    str(input.new_source) ??
    str(input.code_content) ??
    str(input.text);
  return text === null ? [] : [{ target, text }];
}

/**
 * For a write or edit tool call: per file, its language, the lines written and, for Markdown,
 * the shape and headings. Nothing else of the text is returned.
 */
export function writtenContentOf(name, input, targets) {
  return newTextByTarget(name, input, targets).map(({ target, text }) => {
    const language = languageOf(target);
    const entry = { path: target, language, lines: countLines(text) };
    if (language === MARKDOWN) {
      const shape = markdownShape(text);
      entry.markdown = { kind: markdownKindOf(target), counts: shape.counts };
      entry.headings = shape.headings;
    }
    return entry;
  });
}

/** A skill a tool call used: Claude Code's Skill tool (`plugin:skill` or `skill`), or an older SlashCommand. */
export function skillOfToolCall(name, input) {
  if (!input || typeof input !== 'object') return null;
  const lower = String(name || '').toLowerCase();
  if (lower === 'skill') {
    const s = str(input.skill) ?? str(input.name) ?? str(input.command);
    return s ? s.replace(/^\//, '').trim().slice(0, 120) || null : null;
  }
  if (lower === 'slashcommand') {
    const s = str(input.command);
    const first = s ? s.trim().split(/\s+/)[0] : '';
    return first ? first.replace(/^\//, '').slice(0, 120) || null : null;
  }
  return null;
}

const MARKDOWN_FILE = /\.(md|mdx|mdc|markdown)$/i;

/** Whether a path names a Markdown file (`.md`, `.mdx`, `.mdc`, `.markdown`). */
export function isMarkdownPath(filePath) {
  return MARKDOWN_FILE.test(String(filePath || ''));
}

/**
 * The skill a `SKILL.md` path belongs to: the name of its folder when that folder sits in a
 * `skills` folder (`~/.claude/skills/<name>/SKILL.md`, `<project>/.claude/skills/<name>/SKILL.md`,
 * a plugin's `skills/<name>/SKILL.md`, `~/.codex/skills/<name>/SKILL.md`). From the path alone.
 */
export function skillOfSkillFile(filePath) {
  const parts = String(filePath || '').split(/[\\/]+/);
  if (parts.length < 3 || parts[parts.length - 1].toLowerCase() !== 'skill.md') return null;
  const name = parts[parts.length - 2];
  // `skills/<name>/SKILL.md`, or one level of grouping (`skills/.system/<name>/SKILL.md`)
  if (parts[parts.length - 3] === 'skills' || (parts.length >= 4 && parts[parts.length - 4] === 'skills')) {
    return name && name !== '.' && name !== '..' ? name.slice(0, 120) : null;
  }
  return null;
}

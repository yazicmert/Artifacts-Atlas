/** The sections of the details: what a file is, where it came from, what a session cost. */
import { apiRequest } from '/window/api.js';
import { mapNodeLogo } from '/window/map-marks.js';
import { Icons, brandLogo, iconSvg } from '/window/marks.js';
import { likelyPart } from '/window/scan-summary.js';
import { uiState } from '/window/state.js';
import {
  NODE_TYPE_LABELS,
  RISK_DOT_CLASS,
  RISK_LABELS,
  escapeHtml,
  fileManagerName,
  formatBytes,
  formatDate,
  originBadge,
  originShortBadge,
  plain,
  pluralize,
  riskBadge,
  sentenceCase
} from '/window/words.js';

const countAndSize = ({ count, bytes }) => `${pluralize(count, 'file')} · ${formatBytes(bytes)}`;

/** One line of facts. `key` and `value` are safe for the page already. */
function rowHtml(key, value, { hint = '', isPath = false } = {}) {
  return `<div class="kv-item"${hint ? ` title="${escapeHtml(hint)}"` : ''}><span class="kv-key">${key}</span><span class="kv-val${isPath ? ' mono' : ''}">${value}</span></div>`;
}

const sectionHtml = (title, body) =>
  body ? `<div class="inspector-section">
      <div class="inspector-section-title">${title}</div>
      ${body}
    </div>` : '';

const noteHtml = (text) => `<div class="inspector-note">${text}</div>`;

const COST_PART_LABELS = {
  output: ['Its output', 'Files it wrote into your projects, and existing files it changed. The work it delivered; never offered as a leftover.'],
  likely: ['Likely made by its commands', 'Files and dependency folders a command it ran names as its output (installs, builds, folders, redirected output). Inferred, not recorded; never offered as a leftover.'],
  scratch: ['Created elsewhere', 'Files a tool call of the session created outside your projects: screenshots, tests, temporary scripts.'],
  kept: ['Kept by the app for it', 'Files the application stores for the session: tool results, subagent files, todo lists, debug logs.'],
  record: ['Its own record', 'The conversation record. It links the prompt to every file here, so it is never offered with the leftovers.']
};

function costRowHtml(part, cost) {
  const p = part === 'likely' ? likelyPart(cost.parts.likely, cost.likelyMeasured) : cost.parts[part];
  if (!p || (part === 'likely' && p.count === 0)) return '';
  const [label, hint] = COST_PART_LABELS[part];
  const isUnknown = part === 'output' && p.count === 0 && cost.recordedOperations === 0;
  return rowHtml(label, isUnknown ? 'Not recorded' : countAndSize(p), { hint });
}

/* What one session (named by the prompt that started it) left behind, and what it cost
   beyond the work it delivered. These are lower bounds: files made by commands it ran,
   such as installs and builds, count only as likely and only when the command names them. */
function sessionCostHtml(meta) {
  const cost = meta.cost;
  if (!meta.session || !cost) return '';
  const rows = Object.keys(COST_PART_LABELS).map((part) => costRowHtml(part, cost)).join('');
  const truncated = uiState.activeState?.scan?.truncated;
  const action = cost.possiblyRunning
    ? `<div class="inspector-note">This session changed in the last hour or has no date, so it may still be running. Its files are not offered for removal.</div>`
    : `<button id="select-session-leftovers-btn" class="secondary-btn" type="button">Select What It Left Behind</button>
       <div class="inspector-note">Selects files it created outside your projects and files the app keeps for this session only. Its record, your project files and files shared with other sessions stay. Every file is reviewed before it moves.</div>`;
  return `
    <div class="inspector-section">
      <div class="inspector-section-title">What this prompt cost</div>
      <div class="cost-headline">
        <span class="cost-value">${formatBytes(cost.costBytes)}</span>
        <span class="cost-meta">at least ${pluralize(cost.costCount, 'file')} beyond its output${cost.shared > 0 ? ` · ${cost.shared} shared with other sessions` : ''}</span>
      </div>
      <div class="kv-list">${rows}</div>
      <div class="inspector-note">At least: files made by commands it ran count only as likely, and only when the command names them.${truncated ? ' This scan reached the file limit, so files past it are not counted here.' : ''}</div>
      ${action}
    </div>`;
}

// What a kind is made of, by file type, largest first
function breakdownHtml(breakdown) {
  if (!breakdown || !Array.isArray(breakdown.types) || breakdown.types.length === 0) return '';
  const rows = breakdown.types.map((t) => `<div class="kv-item"><span class="kv-key mono">${escapeHtml(t.type)}</span><span class="kv-val">${countAndSize(t)}</span></div>`).join('');
  return `
    <div class="inspector-section">
      <div class="inspector-section-title">Largest file types</div>
      <div class="kv-list">${rows}</div>
      ${breakdown.otherTypes > 0 ? `<div class="inspector-note">And ${pluralize(breakdown.otherTypes, 'other type')}. Open the kind on the map to see its folders.</div>` : ''}
    </div>`;
}

const PROMPT_UNAVAILABLE_REASONS = {
  NOT_RECORDED_FOR_THIS_APP: 'Prompts cannot be read from this app\'s session records.',
  NO_PROMPT_IN_TRANSCRIPT: 'No prompt was found at the start of this session\'s record.',
  TRANSCRIPT_NOT_FOUND: 'The session\'s record is no longer on disk.',
  TRANSCRIPT_NOT_READABLE: 'The session\'s record could not be read. See Permissions.'
};

function promptCardHtml(p) {
  const text = p.available
    ? `<pre class="prompt-text">${escapeHtml(p.text)}${p.truncated ? '…' : ''}</pre>`
    : `<div class="row-detail">${escapeHtml(PROMPT_UNAVAILABLE_REASONS[p.reason] || 'Not available.')}</div>`;
  return `
      <div class="prompt-card">
        <div class="prompt-card-head">
          <strong>${escapeHtml(p.title || 'Session')}</strong>
          <span>${escapeHtml(formatDate(p.startedAt) || '')}</span>
        </div>
        ${text}
      </div>`;
}

/* The prompt that started the session(s) behind the selected item. It is read from the
   session's own record when the item is selected and is not kept by Artifact Atlas. */
export async function loadNodePrompts(node) {
  const box = document.getElementById('inspector-prompt-section');
  if (!box) return;
  let res;
  try {
    res = await apiRequest('/api/node/prompt', 'POST', { nodeId: node.id });
  } catch {
    return;
  }
  // The selection may have changed while the request was running
  const current = document.getElementById('inspector-prompt-section');
  if (current !== box || uiState.inspectedNodeId !== node.id || !res.prompts || res.prompts.length === 0) {
    return;
  }
  const many = res.sessionCount > 1;
  box.innerHTML = `
    <div class="inspector-section">
      <div class="inspector-section-title">${many ? 'Starting prompts' : 'Starting prompt'}</div>
      ${res.prompts.map(promptCardHtml).join('')}
      ${
        res.sessionCount > res.prompts.length
          ? `<div class="inspector-note">Showing the first ${res.prompts.length} of ${res.sessionCount} sessions linked to this item.</div>`
          : ''
      }
      <div class="inspector-note">Read from the session's own record just now. Artifact Atlas does not keep it.</div>
    </div>`;
}

/* How well a place is known: the app's own documentation names it, or only its layout is known. */
export const BASIS_LABELS = { documented: 'Documented', known: 'Known layout' };
const BASIS_TITLES = {
  documented: "The app's own documentation says what this is.",
  known: "Known from the app's folder layout. The app's documentation, as far as checked, does not describe it."
};

function basisTag(basis, source) {
  const label = BASIS_LABELS[basis] || 'Not recognised';
  const title = source ? `From ${source}` : BASIS_TITLES[basis] || 'Artifact Atlas does not know this place.';
  return `<span class="extension-tag" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`;
}

/* What a file is and what it still belongs to: facts only, they decide nothing. */
function whatItIsHtml(decision, meta) {
  if (!decision) return '';
  const { place, facts = [] } = decision;
  const unknown = !place && meta.artifactType === 'UNKNOWN';
  if (!place && !unknown && !facts.length) return '';
  const lead = place?.what || (unknown ? 'Artifact Atlas does not know what this file is. Look at it before you decide.' : '');
  return `
    <div class="inspector-section" id="inspector-place">
      <div class="inspector-section-title">What it is${place || unknown ? ` ${basisTag(place?.basis, place?.source)}` : ''}</div>
      ${lead ? `<div class="inspector-note">${escapeHtml(lead)}</div>` : ''}
      ${facts.map((f) => `<div class="inspector-note">${escapeHtml(f)}</div>`).join('')}
      ${place?.source ? `<div class="inspector-note fact-source">Source: ${escapeHtml(place.source)}</div>` : ''}
    </div>`;
}

/* Why a file has its label: what the rules went by, and whether the app proposes it by itself. */
function decisionHtml(decision, risk) {
  if (!decision) return '';
  const list = (title, items) =>
    items.length ? `<div class="decision-group"><div class="decision-head">${title}</div><ul>${items.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>` : '';
  return `
    <div class="inspector-section" id="inspector-decision">
      <div class="inspector-section-title">Why “${escapeHtml(RISK_LABELS[risk] || risk)}”</div>
      ${list('Speaks for removing it', decision.for)}
      ${list('Speaks for keeping it', decision.against)}
      <div class="inspector-note">${escapeHtml(decision.suggestion)}</div>
    </div>`;
}

const isArtifact = (node) => node.nodeType === 'ARTIFACT';

/** What kind of thing it is, in small words above its name. */
function kindOf(node, decision) {
  if (!isArtifact(node)) return NODE_TYPE_LABELS[node.nodeType] || sentenceCase(node.nodeType);
  const { artifactType } = node.metadata || {};
  return artifactType === 'UNKNOWN' && decision?.place ? 'App file' : sentenceCase(artifactType);
}

function fileRowsHtml(meta) {
  const size = meta.onlineOnly ? `Online only: ${formatBytes(meta.onlineBytes)}, none on this disk` : formatBytes(meta.sizeBytes);
  return rowHtml('Size', size) + rowHtml('Modified', escapeHtml(formatDate(meta.modifiedAt) || 'Unknown')) + rowHtml('Sessions', meta.sessionIds?.length || 0);
}

/** A mark that stands for many files: how many, their size, and how many of each label. */
function summaryRowsHtml({ summary, path, session }) {
  const measured = summary.measuredBytes > 0
    ? rowHtml('Measured, not listed', countAndSize({ count: summary.measuredFileCount || 0, bytes: summary.measuredBytes }), { hint: 'Dependency and Git folders and files past the file limit: counted and sized, not listed' })
    : '';
  const risks = ['LOW', 'REVIEW', 'HIGH', 'PROTECTED']
    .filter((risk) => summary.riskCounts?.[risk] > 0)
    .map((risk) => rowHtml(`<span class="legend-dot ${RISK_DOT_CLASS[risk]}"></span> ${escapeHtml(RISK_LABELS[risk])}`, pluralize(summary.riskCounts[risk], 'file')));
  return [
    rowHtml('Files', Number(summary.artifactCount || 0).toLocaleString('en-US')),
    rowHtml('Size', formatBytes(summary.bytes || 0)),
    measured,
    ...risks,
    path && !session ? rowHtml('Path', escapeHtml(path), { isPath: true }) : ''
  ].join('');
}

/** What can be done with a mark that stands for many files. */
function manyFilesNoteHtml(node, meta) {
  const isApp = node.nodeType === 'AI_APPLICATION';
  const open = node.drillId ? 'Click it on the map to open it. ' : '';
  if (meta.measuredOnly && meta.pastLimit) {
    return noteHtml(`${open}These files are past the scan's file limit: counted and sized by folder, but not listed, so they cannot be selected here. Show the folder to look at them, or scan a narrower set of folders.`);
  }
  if (meta.measuredOnly) {
    return noteHtml(`${open}Dependency and Git folders are measured as a whole: counted and sized, never listed file by file. They are never offered for cleanup; remove them with your package manager or Git.`);
  }
  if (!meta.summary || isApp || meta.cost) return '';
  return `${noteHtml(`${open}Cleanup moves files one by one; protected files are never moved.`)}
             <button id="select-level-files-btn" class="secondary-btn" type="button">Select These ${pluralize(meta.summary.artifactCount, 'File')}</button>`;
}

function headHtml(node, decision) {
  const meta = node.metadata || {};
  const isFile = isArtifact(node);
  const canShow = (isFile || meta.path || meta.measuredOnly) && !meta.session && node.nodeType !== 'AI_APPLICATION';
  return `
    <div class="inspector-head">
      <div>
        <div class="inspector-kicker">${iconSvg(Icons ? Icons.forNode(node) : 'unknown', 14)}${escapeHtml(kindOf(node, decision))}</div>
        <h3 class="inspector-title">${brandLogo(mapNodeLogo(node))}${escapeHtml(node.label)}</h3>
      </div>
      ${isFile ? `<div class="badge-row">${riskBadge(meta.cleanupClassification)}${originBadge(meta.provenanceConfidence)}</div>` : ''}
      <div class="kv-list">
        ${isFile ? fileRowsHtml(meta) : ''}
        ${meta.canonicalPath ? rowHtml('Path', escapeHtml(meta.canonicalPath), { isPath: true }) : ''}
        ${meta.summary ? summaryRowsHtml(meta) : ''}
      </div>
      ${canShow ? `<button id="node-reveal-btn" class="secondary-btn inspector-reveal-btn" type="button">Show in ${fileManagerName()}</button>` : ''}
      ${isFile && decision?.hasStory ? '<button id="node-story-btn" class="secondary-btn inspector-reveal-btn" type="button">Show Its Story in Network</button>' : ''}
      ${manyFilesNoteHtml(node, meta)}
    </div>`;
}

/** What is lost without it. The place's own words, and the label's when they say more: why it asks for more care. */
function ifRemovedHtml(meta, place) {
  const labelSaysMore = !place || (['HIGH', 'PROTECTED'].includes(meta.cleanupClassification) && meta.cleanupExplanation !== place.what);
  const notes = [
    place ? escapeHtml(place.lose) : null,
    labelSaysMore ? plain(meta.cleanupExplanation) : null,
    labelSaysMore && meta.deletionConsequences !== place?.lose ? plain(meta.deletionConsequences) : null
  ];
  return sectionHtml('If you remove it', notes.filter((n) => n !== null).map(noteHtml).join(''));
}

const evidenceCardHtml = (ev) => `
          <div class="evidence-card">
            <div class="evidence-card-header">
              <span>${escapeHtml(sentenceCase(ev.sourceType))}</span>
              ${originShortBadge(ev.confidence)}
            </div>
            <div class="row-detail">${plain(ev.summary)}</div>
            ${ev.sourceRef ? `<div class="row-path mono">${escapeHtml(ev.sourceRef)}</div>` : ''}
          </div>`;

const hopCardHtml = (hop) => `
          <div class="hop-card">
            <div class="hop-card-header">
              <span>${escapeHtml(sentenceCase(hop.edgeType))} ${escapeHtml(hop.toNodeLabel)}</span>
              ${originShortBadge(hop.confidence)}
            </div>
            ${hop.explanation ? `<div class="row-detail">${plain(hop.explanation)}</div>` : ''}
          </div>`;

function fileSectionsHtml(meta, decision) {
  return [
    whatItIsHtml(decision, meta),
    decisionHtml(decision, meta.cleanupClassification),
    ifRemovedHtml(meta, decision?.place),
    sectionHtml('Also used elsewhere', (meta.sharedDependencyIndicators || []).map((text) => noteHtml(escapeHtml(text))).join('')),
    sectionHtml('How we know', (meta.evidence || []).map(evidenceCardHtml).join(''))
  ].join('');
}

/** Everything the details say of a mark. */
export function detailsHtml(node, trace, decision) {
  const meta = node.metadata || {};
  return `${headHtml(node, decision)}
    ${sessionCostHtml(meta)}
    <div id="inspector-prompt-section"></div>
    ${breakdownHtml(meta.breakdown)}
    ${isArtifact(node) ? fileSectionsHtml(meta, decision) : ''}
    ${sectionHtml('Where it came from', (trace?.provenanceHops || []).map(hopCardHtml).join(''))}`;
}

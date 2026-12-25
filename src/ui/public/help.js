/**
 * Settings → Help: a report the user writes, reads as it will be handed over and submits on
 * GitHub themselves, the diagnostics they can copy, and short answers. The report is held only in
 * this window while it is open; the backend makes the address (src/platform/problem-report.js).
 */
export const REPORT_KINDS = [
  { id: 'problem', label: 'A problem', title: 'Problem', first: 'What happened', firstHint: 'What you did, and what the app did or said', second: 'What you expected, or how to see it again', heading: 'What was expected, or how to see it again' },
  { id: 'idea', label: 'An idea', title: 'Idea', first: 'What would help', firstHint: 'What you would like the app to do', second: 'When it would help' },
  { id: 'question', label: 'A question', title: 'Question', first: 'What you would like to know', firstHint: 'What you are trying to do, or what is not clear', firstHeading: 'What I would like to know', second: 'What you tried', heading: 'What I tried' }
];

const TITLE_LENGTH = 90;
const kindOf = (id) => REPORT_KINDS.find((k) => k.id === id) || REPORT_KINDS[0];

/** The kind and the first line of what was written. The text itself keeps the line in full. */
export function reportTitle({ kind, what }) {
  const line = String(what || '').trim().split('\n')[0].replace(/\s+/g, ' ').trim();
  if (!line) return '';
  const letters = [...line];
  const short = letters.length > TITLE_LENGTH ? `${letters.slice(0, TITLE_LENGTH).join('').replace(/\s+\S*$/, '')}…` : line;
  return `${kindOf(kind).title}: ${short}`;
}

/** The text of the report: what the user wrote, then the facts unless they were left out. */
export function reportText({ kind, what, more, facts }) {
  const k = kindOf(kind);
  const parts = [];
  if (String(what || '').trim()) parts.push(`### ${k.firstHeading || k.first}\n\n${what.trim()}`);
  if (String(more || '').trim()) parts.push(`### ${k.heading || k.second}\n\n${more.trim()}`);
  if (facts) parts.push(`### Version and system\n\nArtifact Atlas ${facts.version}\n${facts.system}\nShowing ${facts.data}`);
  return parts.length ? `${parts.join('\n\n')}\n` : '';
}

/** A folder of a home, which usually names a person: the window points it out, never changes it. */
export const namesHomeFolder = (text) => /(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]Users[\\/])[^\s\\/]/i.test(String(text || ''));

const REPORT_ERRORS = {
  REPORT_TITLE_INVALID: 'The title is empty or holds something GitHub does not take. Change it and try again.',
  REPORT_TEXT_INVALID: 'The text is empty, too long for an issue, or holds characters GitHub does not take. Change it and try again.'
};

function answersHtml({ windows, device, waits }) {
  const answer = (question, ...lines) => `<details class="help-answer"><summary>${question}</summary>${lines.map((l) => `<p>${l}</p>`).join('')}</details>`;
  return [
    answer(
      'An app or some files are missing',
      `Choose App lists the AI apps found on ${device}; one that is not there can be chosen by its path.`,
      'Project, dependency and Git folders are counted only when you allow them under Permissions.',
      windows ? 'Claude Code and Codex inside Linux (WSL) are read once you add your Linux home under Other Apps.' : 'Folders macOS protects need Full Disk Access; the Permissions section shows whether it is on.'
    ),
    answer(
      'What the four labels mean',
      '<strong>Safe to remove</strong>: the app can work without it or makes it again. <strong>Review first</strong>: look before you decide. <strong>High risk</strong>: sessions, your work or something hard to get back; it moves only one file at a time, after a second question. <strong>Protected</strong>: never moved.',
      'Select a file to see why it has its label.'
    ),
    answer(
      'Removing files and getting them back',
      `Files you remove move to the Quarantine and can be put back from its tab. You can empty those older than ${waits.manualDays} days, from a list you confirm. A cleanup you confirmed is deleted after ${waits.scheduledDays} days, while the app is open, unless its app makes the files again. You can change both waits under Cleanup.`,
      'A file in the Quarantine still takes its space until it is deleted.'
    ),
    answer(
      'What each tab shows',
      '<strong>Map</strong> and <strong>Sizes</strong>: what the app left, where it came from and how much space it takes; click a row of Sizes for its largest files. <strong>Insights</strong>: what changed since the last scan and what can be cleaned up. <strong>Wrapped</strong>: how the work in your sessions went, with a picture to share at the end: numbers only, and Atlas sends it nowhere.',
      '<strong>Network</strong>: your newest prompts by day, with the files each changed and whether its last test, build or check ended with an error. Left Unfinished lists work whose last run ended with an error, or that you stopped. Between Apps tells which files passed from one app to another, and Links and Numbers which later prompt came back to a file. Open a prompt for its steps in order, such as edits, commands and tests, and for the command that opens its chat again, which you paste into a terminal, or a file for its story: which prompt changed it, what ended with an error, and where another app took over. Rest the pointer on a file, or click it to keep it open, and the Preview at the side shows the lines a prompt changed in it, before and after, as they were then, as long as the app still has the session’s record. File History goes through a file’s recorded changes one at a time. The box above finds a file or a prompt by a word. Other apps are part of it once you add them there; their prompts show only if you say so. They come from the app’s own records, so what was not recorded is not there.'
    ),
    answer(
      windows ? 'The summary next to the clock' : 'The summary in the menu bar',
      `Off until you turn it on under General. It shows each app’s size at your last scans, what can be removed and the next deletion. Click an app to see what takes its space, how much its leftovers changed since your earlier scans (project folders left out), or to scan it again. With the window closed, <strong>Refresh</strong> there scans the apps in the list again and shows how many files are new; you can also have it look by itself every few hours, under General. <strong>Show which app is at work now</strong>, also under General, watches the apps’ own folders and says which one is writing its session records and how many files it has written there; it opens no file and does not watch your projects. The summary keeps Artifact Atlas in the ${windows ? 'notification area' : 'menu bar'} after you close the window; scheduled deletions run only while the window is open.`
    ),
    answer(
      `What leaves ${device}`,
      'Only the check for a new version, and its download when you ask for it. Neither says anything about you or your files, and the check can be turned off under General. A report goes to GitHub only when you open it there from Help, and is public only once you submit it.'
    )
  ].join('');
}

export function helpPanelHtml({ windows, device, waits, escapeHtml }) {
  return `<div class="inspector-section">
      <h3 class="inspector-section-title">Report a problem or share an idea</h3>
      <fieldset class="help-kinds">
        <legend class="sr-only">What is it?</legend>
        ${REPORT_KINDS.map((k) => `<label class="settings-check"><input type="radio" name="help-kind" value="${k.id}" /> <span>${escapeHtml(k.label)}</span></label>`).join('')}
      </fieldset>
      <div class="help-field">
        <label class="field-label" for="help-what" id="help-what-label"></label>
        <textarea id="help-what" class="help-text" rows="4"></textarea>
      </div>
      <div class="help-field">
        <label class="field-label" for="help-more"><span id="help-more-label"></span> <span class="help-optional">(optional)</span></label>
        <textarea id="help-more" class="help-text" rows="2"></textarea>
      </div>
      <label class="settings-check"><input type="checkbox" id="help-facts" /> <span>Add the app’s version, the system and whether the sample is shown</span></label>

      <div class="help-handover">
        <h4 class="field-label">What will be handed over</h4>
        <p class="inspector-note">Exactly this and nothing else. Change or remove anything here.</p>
        <div class="help-field">
          <label class="field-label" for="help-title">Title</label>
          <input id="help-title" class="text-input" type="text" maxlength="200" autocomplete="off" />
        </div>
        <div class="help-field">
          <label class="field-label" for="help-body">Text</label>
          <textarea id="help-body" class="help-text mono" rows="8" placeholder="What you write above appears here."></textarea>
        </div>
        <p id="help-edited" class="inspector-note" hidden>You changed it here, so the fields above no longer do. <button id="help-rebuild" class="link-btn" type="button">Write It Again From the Fields</button></p>
        <p id="help-path" class="inspector-note" role="status" hidden>The text names a folder of your user account, which may show your name. Remove it if you would rather not share it.</p>
      </div>

      <p class="inspector-note"><strong>Open on GitHub</strong> shows a new issue in your browser with this text filled in, so GitHub gets the text when the page opens. Nothing is posted until you read it once more and submit it there. Issues are public and need a GitHub account; without one, copy the report and ask someone who has one to post it. Artifact Atlas sends nothing itself and does not keep the text.</p>
      <div class="settings-actions">
        <button id="help-send" class="primary-btn" type="button">Open on GitHub</button>
        <button id="help-copy" class="secondary-btn" type="button">Copy Report</button>
        <button id="help-clear" class="ghost-btn" type="button">Clear</button>
      </div>
      <div id="help-status" class="help-status" role="status"></div>
      <p class="inspector-note"><button class="link-btn" type="button" data-help-target="help:issues">See What Others Reported</button></p>
      <p class="inspector-note">For a security problem, do not write a public issue: <button class="link-btn" type="button" data-help-target="help:security">Report It Privately</button></p>
    </div>
    <div class="inspector-section">
      <h3 class="inspector-section-title">Diagnostics</h3>
      <p class="inspector-note">They help when an app’s files are not recognised, and help support more apps. They are never part of the report: copy them and paste them into the issue yourself if you want to.</p>
      <p class="inspector-note">They hold the version, the scanned app’s name, how its records are built (field names, types and kinds), and <strong>the names and sizes of the largest folders Atlas could not classify, which can name a project</strong>. Never a prompt or a reply. Read them first; you can remove lines.</p>
      <label class="settings-check"><input type="checkbox" id="settings-diagnostics-all"> <span>Every app Atlas knows, not only the scanned one (longer)</span></label>
      <button id="settings-diagnostics-btn" class="secondary-btn help-collect" type="button">Collect Diagnostics</button>
      <div id="settings-diagnostics" class="diagnostics-box hidden">
        <textarea id="settings-diagnostics-text" class="diagnostics-text mono" spellcheck="false" aria-label="Diagnostics"></textarea>
        <button id="settings-diagnostics-copy" class="secondary-btn" type="button">Copy Diagnostics</button>
      </div>
    </div>
    <div class="inspector-section">
      <h3 class="inspector-section-title">Answers</h3>
      <div class="help-answers">${answersHtml({ windows, device: escapeHtml(device), waits })}</div>
      <p class="inspector-note help-links"><button class="link-btn" type="button" data-help-target="docs:overview">About Permissions</button> <button class="link-btn" type="button" data-help-target="help:privacy">Privacy Policy</button></p>
    </div>`;
}

/** `draft` belongs to the window, so closing Settings by accident does not lose a report. */
export function wireHelpPanel({ root, draft, apiRequest, showToast, openTarget, windows }) {
  const el = (id) => root.querySelector(`#${id}`);
  const title = el('help-title');
  const text = el('help-body');
  const status = el('help-status');
  let facts = null;

  const hint = () => {
    el('help-path').hidden = !namesHomeFolder(`${title.value}\n${text.value}`);
    el('help-edited').hidden = !draft.edited;
    const empty = !title.value.trim() || !text.value.trim();
    el('help-send').disabled = empty;
    el('help-copy').disabled = !text.value.trim();
  };
  // Tall enough to show the whole report, within reason
  const fit = () => {
    text.style.height = 'auto';
    if (text.scrollHeight) text.style.height = `${Math.min(text.scrollHeight + 2, 420)}px`;
  };
  // What is handed over follows the fields until the user changes it by hand
  const write = () => {
    if (!draft.edited) {
      const written = Boolean((draft.what || '').trim() || (draft.more || '').trim());
      draft.title = reportTitle(draft);
      draft.text = written ? reportText({ ...draft, facts: draft.facts === false ? null : facts }) : '';
    }
    title.value = draft.title;
    text.value = draft.text;
    fit();
    hint();
  };
  const show = () => {
    const kind = kindOf(draft.kind);
    root.querySelector(`input[name="help-kind"][value="${kind.id}"]`).checked = true;
    el('help-what-label').textContent = kind.first;
    el('help-what').placeholder = kind.firstHint;
    el('help-more-label').textContent = kind.second;
    el('help-what').value = draft.what || '';
    el('help-more').value = draft.more || '';
    el('help-facts').checked = draft.facts !== false;
    write();
  };
  const say = (message, ...buttons) => {
    status.textContent = message;
    if (buttons.length) {
      const row = document.createElement('div');
      row.className = 'settings-actions';
      row.append(
        ...buttons.map(([label, run]) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'secondary-btn';
          b.textContent = label;
          b.addEventListener('click', run);
          return b;
        })
      );
      status.append(row);
    }
    if (message) status.scrollIntoView({ block: 'nearest' });
  };
  const copy = async (area, done) => {
    try {
      await navigator.clipboard.writeText(area.value);
      showToast(done);
    } catch {
      // The text is selected, so the usual copy shortcut works
      area.focus();
      area.select();
      showToast(`Selected. Press ${windows ? 'Ctrl' : '⌘'}+C to copy.`);
    }
  };
  const copyReport = () => copy(text, 'Report copied.');
  const open = async (titleOnly) => {
    try {
      const res = await apiRequest('/api/help/report', 'POST', titleOnly ? { title: title.value, titleOnly: true } : { title: title.value, body: text.value });
      if (!res.opened) window.open(res.url, '_blank', 'noopener');
      if (titleOnly) say('The page opens with the title only. Copy the report, paste it there and submit it.');
      else say('The page opens in your browser with your text. Nothing is posted until you submit it there. If the page is empty or does not open, copy the report and paste it.', ['Open With the Title Only', () => open(true)]);
    } catch (err) {
      if (err.message === 'REPORT_TOO_LONG_FOR_LINK' && !titleOnly) {
        say('This text is too long to fill in the page by itself. Nothing was cut or opened. Copy the report, open the page with the title only, and paste it there.', ['Open With the Title Only', () => open(true)]);
      } else {
        say(err.message === 'REPORT_TOO_LONG_FOR_LINK' ? 'The title is too long for the page. Shorten it and try again.' : REPORT_ERRORS[err.message] || 'The page could not be opened. Copy the report instead.');
      }
    }
  };

  root.addEventListener('change', (e) => {
    if (e.target.name === 'help-kind') {
      draft.kind = e.target.value;
      show();
    } else if (e.target.id === 'help-facts') {
      draft.facts = e.target.checked;
      write();
    }
  });
  root.addEventListener('input', (e) => {
    const field = { 'help-what': 'what', 'help-more': 'more' }[e.target.id];
    if (field) {
      draft[field] = e.target.value;
      write();
    } else if (e.target === title || e.target === text) {
      draft.edited = true;
      draft.title = title.value;
      draft.text = text.value;
      hint();
    }
  });
  root.addEventListener('click', (e) => {
    const target = e.target.closest('[data-help-target]');
    if (target) openTarget(target.dataset.helpTarget);
  });
  el('help-rebuild').addEventListener('click', () => {
    draft.edited = false;
    write();
    text.focus();
  });
  el('help-send').addEventListener('click', () => open(false));
  el('help-copy').addEventListener('click', copyReport);
  el('help-clear').addEventListener('click', () => {
    for (const key of Object.keys(draft)) delete draft[key];
    say('');
    show();
    el('help-what').focus();
  });

  el('settings-diagnostics-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Collecting…';
    try {
      const res = await apiRequest('/api/diagnostics', 'POST', { all: el('settings-diagnostics-all').checked });
      const area = el('settings-diagnostics-text');
      area.value = res.text;
      el('settings-diagnostics').classList.remove('hidden');
      area.focus();
      area.setSelectionRange(0, 0);
      btn.textContent = 'Collect Again';
    } catch (err) {
      showToast(`Could not collect diagnostics: ${err.message}`);
      btn.textContent = 'Collect Diagnostics';
    } finally {
      btn.disabled = false;
    }
  });
  el('settings-diagnostics-copy').addEventListener('click', () => copy(el('settings-diagnostics-text'), 'Diagnostics copied.'));

  show();
  apiRequest('/api/help/facts')
    .then((res) => {
      facts = res.facts;
      write();
    })
    .catch(() => {});
}

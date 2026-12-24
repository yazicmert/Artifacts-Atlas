// The For teams page: an example report that changes with what the visitor would want in it, and
// a few questions whose answers become an email the visitor reads and sends. Everything stays in
// the page: nothing is sent, kept or loaded from here.
(function () {
  // An invented team: what each computer holds, as [app, GB, age of its oldest record in days]
  var APPS = {
    claude: { name: 'Claude Code', logo: 'claudecode' },
    codex: { name: 'Codex', logo: 'codex' },
    cursor: { name: 'Cursor', logo: 'cursor' },
    copilot: { name: 'GitHub Copilot', logo: 'githubcopilot' }
  };
  var TEAM = [
    { name: 'Computer 1', projects: ['garden-shop', 'booking-app'], holds: [['claude', 6.4, 29], ['cursor', 4.1, 212]] },
    { name: 'Computer 2', projects: ['garden-shop'], holds: [['claude', 3.2, 28], ['codex', 9.8, 171]] },
    { name: 'Computer 3', projects: ['museum-guide'], holds: [['cursor', 7.5, 341]] },
    { name: 'Computer 4', projects: ['booking-app'], holds: [['copilot', 0.6, 95], ['claude', 1.9, 17]] },
    { name: 'Computer 5', projects: ['garden-shop', 'museum-guide'], holds: [['codex', 12.3, 203], ['cursor', 2.2, 64]] },
    { name: 'Computer 6', projects: ['booking-app'], holds: [['copilot', 0.4, 58]] },
    { name: 'Computer 7', projects: ['museum-guide'], holds: [['claude', 8.7, 30], ['codex', 5.1, 88]] },
    { name: 'Computer 8', projects: ['garden-shop'], holds: [['cursor', 3.3, 126]] }
  ];
  var PARTS = [
    { id: 'space', name: 'Space it takes', on: true },
    { id: 'oldest', name: 'Age of the oldest record', on: true },
    { id: 'limit', name: 'Records older than a limit', on: true },
    { id: 'projects', name: 'Project names', on: false },
    { id: 'computers', name: 'Which computer', on: false }
  ];
  var LIMITS = [30, 90, 180];
  var MAX_ADDRESS = 1900;
  // Written here and never read from the page: what opens is always an email to this address
  var TO = 'teams@muzaffermertyazici.engineer';

  function gb(n) { return (Math.round(n * 10) / 10).toFixed(1) + ' GB'; }
  function days(n) { return n + ' days'; }
  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /** The rows of the report: one for each app, or for each app on each computer. */
  function rowsOf(on) {
    var rows = [];
    if (on.computers) {
      TEAM.forEach(function (c) {
        c.holds.forEach(function (h) { rows.push({ app: h[0], computer: c.name, count: 1, gb: h[1], oldest: h[2], ages: [h[2]] }); });
      });
      return rows;
    }
    Object.keys(APPS).forEach(function (app) {
      var row = { app: app, count: 0, gb: 0, oldest: 0, ages: [] };
      TEAM.forEach(function (c) {
        c.holds.forEach(function (h) {
          if (h[0] !== app) return;
          row.count += 1;
          row.gb += h[1];
          row.oldest = Math.max(row.oldest, h[2]);
          row.ages.push(h[2]);
        });
      });
      rows.push(row);
    });
    return rows;
  }

  /** The example report for the chosen parts, as HTML. */
  function reportHtml(on, limit) {
    var rows = rowsOf(on);
    var over = function (ages) { return ages.filter(function (a) { return a > limit; }).length; };
    var figures = [[String(TEAM.length), 'computers'], [String(Object.keys(APPS).length), 'AI apps in use']];
    if (on.space) figures.push([gb(rows.reduce(function (n, r) { return n + r.gb; }, 0)), 'kept on them']);
    if (on.limit) figures.push([String(TEAM.filter(function (c) { return over(c.holds.map(function (h) { return h[2]; })); }).length), 'computers with records older than ' + limit + ' days']);
    var columns = [['App', function (r) { return '<i class="app-logo" style="-webkit-mask-image:url(../logos/' + APPS[r.app].logo + '.svg);mask-image:url(../logos/' + APPS[r.app].logo + '.svg)" aria-hidden="true"></i>' + APPS[r.app].name; }]];
    columns.push(on.computers ? ['Computer', function (r) { return r.computer; }] : ['Computers', function (r) { return r.count; }, true]);
    if (on.space) columns.push(['Space', function (r) { return gb(r.gb); }, true]);
    if (on.oldest) columns.push(['Oldest record', function (r) { return days(r.oldest); }, true]);
    if (on.limit) columns.push(['Over ' + limit + ' days', function (r) { return on.computers ? (over(r.ages) ? 'Yes' : 'No') : over(r.ages) + ' of ' + r.count; }, true]);
    var names = {};
    TEAM.forEach(function (c) { c.projects.forEach(function (p) { names[p] = (names[p] || 0) + 1; }); });
    return '<dl class="tm-figures">' + figures.map(function (f) { return '<div><dt>' + f[1] + '</dt><dd>' + f[0] + '</dd></div>'; }).join('') + '</dl>' +
      '<div class="tm-table" tabindex="0" role="group" aria-label="The example report as a table"><table><thead><tr>' +
      columns.map(function (c) { return '<th scope="col"' + (c[2] ? ' class="num"' : '') + '>' + c[0] + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr>' + columns.map(function (c, i) { return i ? '<td' + (c[2] ? ' class="num"' : '') + '>' + c[1](r) + '</td>' : '<th scope="row">' + c[1](r) + '</th>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>' +
      (on.projects ? '<p class="tm-projects"><strong>Projects</strong> ' + Object.keys(names).map(function (p) { return p + ' (' + names[p] + ')'; }).join(', ') + '</p>' : '');
  }

  /** The visitor's answers as the text of an email: only what they chose or wrote. */
  function answerText(a) {
    var lines = ['Hello,', '', 'About a report on what AI coding apps leave on a team\'s computers.', ''];
    var add = function (label, value) { if (value) lines.push(label + ': ' + value); };
    add('We would want in it', a.parts.join(', ') || 'only the apps and how many computers have them');
    add('People who code with AI tools', a.size);
    add('Tools in use', a.tools.join(', '));
    add('How we keep track today', a.today);
    add('Would we pay for it', a.pay);
    if (a.missing) lines.push('', 'What is missing or would stop us:', a.missing);
    return lines.join('\n') + '\n';
  }

  /** The address that opens the visitor's own mail app, or null when the text is too long for one. */
  function mailAddress(text) {
    var address = 'mailto:' + TO + '?subject=' + encodeURIComponent('Artifact Atlas for teams') + '&body=' + encodeURIComponent(text.replace(/\n/g, '\r\n'));
    return address.length <= MAX_ADDRESS ? address : null;
  }

  var defaults = {};
  PARTS.forEach(function (p) { defaults[p.id] = p.on; });
  window.TEAMS_PAGE = { TEAM: TEAM, APPS: APPS, PARTS: PARTS, LIMITS: LIMITS, defaults: defaults, reportHtml: reportHtml, answerText: answerText, mailAddress: mailAddress };

  if (typeof document === 'undefined') return;
  var form = document.getElementById('tm-form');
  var report = document.getElementById('tm-report');
  if (!form || !report) return;
  document.documentElement.classList.add('tm-live');
  var text = document.getElementById('tm-text');
  var send = document.getElementById('tm-send');
  var copy = document.getElementById('tm-copy');
  var said = document.getElementById('tm-said');
  var touched = false;
  var made = '';

  function chosen() {
    var on = {};
    PARTS.forEach(function (p) { on[p.id] = document.getElementById('tm-' + p.id).checked; });
    return on;
  }
  function limitOf() { return Number(document.getElementById('tm-limit-days').value); }
  function picked(name) {
    return Array.prototype.map.call(form.querySelectorAll('input[name="' + name + '"]:checked'), function (i) { return i.value; });
  }
  function answers() {
    var on = chosen();
    return {
      parts: PARTS.filter(function (p) { return on[p.id]; }).map(function (p) { return p.id === 'limit' ? 'Records older than ' + limitOf() + ' days' : p.name; }),
      size: picked('size')[0], tools: picked('tools'), today: picked('today')[0], pay: picked('pay')[0],
      missing: document.getElementById('tm-missing').value.trim()
    };
  }
  function drawText() {
    // Words the visitor changed in the text are theirs: later choices leave them alone
    if (!touched) text.value = made = answerText(answers());
    said.textContent = '';
  }
  function drawReport() {
    var on = chosen();
    document.getElementById('tm-limit-days').disabled = !on.limit;
    report.innerHTML = reportHtml(on, limitOf());
    drawText();
  }
  document.getElementById('tm-parts').addEventListener('change', drawReport);
  form.addEventListener('input', function (event) {
    if (event.target === text) touched = true;
    else drawText();
  });
  form.addEventListener('submit', function (event) { event.preventDefault(); });
  document.getElementById('tm-again').addEventListener('click', function () { touched = false; drawText(); text.focus(); });
  send.addEventListener('click', function () {
    var address = mailAddress(text.value);
    if (!address) {
      said.textContent = 'This is too long to hand to a mail app. Copy the text and paste it into an email to ' + TO + '.';
      return;
    }
    window.location.href = address;
    said.textContent = 'Your mail app should open with this text. If it does not, copy the text and write to ' + TO + '.';
  });
  copy.addEventListener('click', function () {
    var done = function () { said.textContent = 'Copied. Paste it into an email to ' + TO + '.'; };
    var failed = function () { text.focus(); text.select(); said.textContent = 'Could not copy. The text is selected: copy it yourself.'; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text.value).then(done, failed);
    else failed();
  });
  // Coming back to the page or loading it again, a browser puts back what was ticked and written,
  // before this ran or after it. Words that are not the ones made here are the visitor's.
  function start() {
    touched = text.value !== '' && text.value !== made && text.value !== answerText(answers());
    drawReport();
  }
  window.addEventListener('pageshow', start);
  start();
})();

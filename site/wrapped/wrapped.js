// The example at the top: picking a week or a project tells the story again for it, from what
// the app gave for each (example.js). Without this script the page shows all thirteen weeks.
(function () {
  // The value of a bar, on hover and focus
  var tip = null;
  function show(el, x, y) {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'tip';
      tip.setAttribute('aria-hidden', 'true');
      document.body.appendChild(tip);
    }
    tip.textContent = el.getAttribute('data-tip');
    tip.hidden = false;
    var r = tip.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(document.documentElement.clientWidth - r.width - 8, x + 12)) + 'px';
    tip.style.top = (y + 16 + r.height > window.innerHeight ? y - r.height - 10 : y + 16) + 'px';
  }
  function hide() { if (tip) tip.hidden = true; }
  var tipOf = function (e) { return e.target.closest ? e.target.closest('[data-tip]') : null; };
  document.querySelectorAll('[data-tip]').forEach(function (el) {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', el.getAttribute('data-tip'));
  });
  document.addEventListener('pointermove', function (e) { var el = tipOf(e); if (el) show(el, e.clientX, e.clientY); else hide(); });
  document.addEventListener('focusin', function (e) {
    var el = tipOf(e);
    if (!el || !el.matches(':focus-visible')) return hide();
    var r = el.getBoundingClientRect();
    show(el, r.left, r.bottom - 8);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, { passive: true });

  var x = window.WRAPPED_EXAMPLE;
  var weeks = document.getElementById('weeks');
  if (!x || !weeks) return;
  var keys = document.getElementById('keys');
  var story = document.getElementById('tale-story');
  var lede = document.getElementById('tale-lede');
  var lines = document.getElementById('tale-lines');
  var period = document.getElementById('tale-period');
  var clear = document.getElementById('tale-clear');
  var picked = { week: null, project: null };
  var sessions = function (n) { return n + (n === 1 ? ' session' : ' sessions'); };

  // The bars and the project names become buttons
  var bars = Array.prototype.map.call(weeks.querySelectorAll('.wk'), function (el, i) {
    var w = x.weeks[i];
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'wk';
    b.innerHTML = el.innerHTML;
    b.style.setProperty('--i', i);
    b.tabIndex = i ? -1 : 0;
    var parts = x.projects.filter(function (p) { return w.by[p.slot]; }).map(function (p) { return p.name + ' ' + w.by[p.slot]; });
    b.setAttribute('data-tip', w.long + ': ' + sessions(w.total) + ', ' + parts.join(', '));
    b.setAttribute('aria-label', b.getAttribute('data-tip'));
    b.addEventListener('click', function () { rove(i); picked.week = picked.week === w ? null : w; tell(); });
    el.replaceWith(b);
    return b;
  });
  weeks.setAttribute('role', 'toolbar');
  weeks.setAttribute('aria-label', 'Sessions by week');
  function rove(i) { bars.forEach(function (b, k) { b.tabIndex = k === i ? 0 : -1; }); }
  weeks.addEventListener('keydown', function (e) {
    var i = bars.indexOf(document.activeElement);
    var to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: bars.length - 1 }[e.key];
    if (i < 0 || to === undefined || !bars[to]) return;
    e.preventDefault();
    rove(to);
    bars[to].focus();
  });
  var names = Array.prototype.map.call(keys.querySelectorAll('.key'), function (el, i) {
    var p = x.projects[i];
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'key';
    b.innerHTML = el.innerHTML;
    b.setAttribute('data-tip', p.name + ': ' + sessions(p.sessions));
    b.addEventListener('click', function () { picked.project = picked.project === p ? null : p; tell(); });
    el.replaceWith(b);
    return b;
  });
  clear.addEventListener('click', function () { picked.week = picked.project = null; tell(); bars[0].focus({ preventScroll: true }); rove(0); });
  document.getElementById('tale-hint').hidden = false;
  document.getElementById('tale').classList.add('is-ready');

  // The story keeps its height, so the page below does not jump
  var kept = 0;
  window.addEventListener('resize', function () { kept = 0; story.style.minHeight = ''; });

  function tell() {
    var w = picked.week;
    var p = picked.project;
    var key = (w ? w.label : '') + (w && p ? '|' : '') + (p ? p.name : '') || 'all';
    var v = x.views[key];
    kept = Math.max(kept, story.offsetHeight);
    story.style.minHeight = kept + 'px';
    weeks.classList.toggle('has-pick', Boolean(w));
    bars.forEach(function (b, i) {
      b.setAttribute('aria-pressed', String(x.weeks[i] === w));
      b.querySelectorAll('i').forEach(function (s) { s.classList.toggle('is-dim', Boolean(p) && !s.classList.contains('s' + p.slot)); });
    });
    names.forEach(function (b, i) { b.setAttribute('aria-pressed', String(x.projects[i] === p)); });
    period.textContent = (w ? 'in the week of ' + w.long : 'in all recorded time') + (p ? ', ' + p.name + ' only' : '');
    clear.hidden = !w && !p;
    document.querySelectorAll('.tale-figures [data-n]').forEach(function (el) { el.textContent = v ? v.n[Number(el.getAttribute('data-n'))] : '–'; });
    lede.textContent = v ? v.s.overall : 'No sessions of ' + p.name + ' in this week.';
    lines.replaceChildren();
    Object.keys(x.titles).forEach(function (id) {
      if (!v || !v.s[id]) return;
      var row = document.createElement('div');
      var dt = document.createElement('dt');
      var dd = document.createElement('dd');
      dt.textContent = x.titles[id];
      dd.textContent = v.s[id];
      row.append(dt, dd);
      lines.append(row);
    });
    story.classList.remove('is-new');
    void story.offsetWidth;
    story.classList.add('is-new');
  }
  bars.forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
  names.forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
})();

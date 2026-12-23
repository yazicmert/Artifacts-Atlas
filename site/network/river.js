// Draws the river between the rings, from where they are now: each app's lane, and a band from
// the stretch that had a file to the one that took it over, as the app does
// (drawRiver in src/ui/public/prompt-network.js). Without it the text says the same.
(function () {
  var REACH = 76;
  var serial = 0;

  function draw(box) {
    var svg = box.querySelector('.river-svg');
    if (!svg || box.offsetParent === null) return;
    var at = box.getBoundingClientRect();
    svg.setAttribute('viewBox', '0 0 ' + at.width + ' ' + at.height);
    var ink = {};
    var nodes = Array.prototype.map.call(box.querySelectorAll('.rv-scene'), function (el) {
      var r = el.querySelector('.rv-node').getBoundingClientRect();
      var app = el.getAttribute('data-app');
      ink[app] = 'var(--rv-' + (Number(app) + 1) + ')';
      return { app: app, took: el.getAttribute('data-took') || '', x: r.left + r.width / 2 - at.left, y: r.top + r.height / 2 - at.top };
    });
    var lanes = {};
    nodes.forEach(function (n) {
      (lanes[n.app] = lanes[n.app] || { x: n.x, ys: [] }).ys.push(n.y);
    });
    var bands = '';
    var id = box.dataset.river || (box.dataset.river = 'rv' + (serial += 1));
    nodes.forEach(function (b, to) {
      b.took.split(' ').filter(Boolean).forEach(function (t, k) {
        var from = Number(t.split(':')[0]);
        var files = Number(t.split(':')[1]);
        var a = nodes[from];
        var next = from === to - 1;
        // Straight from the stretch before it the band runs all the way; from further up only
        // the crossing is drawn, out of the other app's lane
        var turn = Math.max(a.y, b.y - REACH);
        var mid = (turn + b.y) / 2;
        lanes[a.app].ys.push(turn);
        var name = id + '-' + to + '-' + k;
        bands += '<linearGradient id="' + name + '" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="' + turn + '" y2="' + b.y + '">' +
          (next ? '' : '<stop offset="0" style="stop-color:' + ink[a.app] + ';stop-opacity:0.3"/>') +
          '<stop offset="0.15" style="stop-color:' + ink[a.app] + '"/><stop offset="0.85" style="stop-color:' + ink[b.app] + '"/></linearGradient>' +
          '<path class="river-band" stroke="url(#' + name + ')" stroke-width="' + Math.min(12, 3 + (files - 1) * 1.5) + '" d="M' + a.x + ' ' + (next ? a.y : turn) + 'V' + turn + 'C' + a.x + ' ' + mid + ' ' + b.x + ' ' + mid + ' ' + b.x + ' ' + b.y + '"/>';
      });
    });
    svg.innerHTML = Object.keys(lanes).map(function (app) {
      var l = lanes[app];
      return '<path class="river-lane" style="stroke:' + ink[app] + '" d="M' + l.x + ' ' + Math.min.apply(null, l.ys) + 'V' + Math.max.apply(null, l.ys) + '"/>';
    }).join('') + bands;
  }

  var rivers = Array.prototype.slice.call(document.querySelectorAll('.river'));
  rivers.forEach(function (box) {
    draw(box);
    // A stretch opened, a file chosen or a narrower window moves the rings
    if ('ResizeObserver' in window) new ResizeObserver(function () { draw(box); }).observe(box);
    if (!('IntersectionObserver' in window)) return;
    box.classList.add('is-waiting');
    var seen = new IntersectionObserver(function (entries) {
      if (!entries.some(function (e) { return e.isIntersecting; })) return;
      box.classList.remove('is-waiting');
      seen.disconnect();
    }, { rootMargin: '0px 0px -15% 0px' });
    seen.observe(box);
  });

  // A file named in the story opens its own
  document.addEventListener('click', function (event) {
    var link = event.target.closest && event.target.closest('a[data-file]');
    var choice = link && document.getElementById(link.getAttribute('data-file'));
    if (choice) choice.checked = true;
  });
})();

// Scroll motion for the page: items of a section come in one after another as it scrolls into
// view, once, and then stay. Survey grids fill dot by dot while their numbers count up. Nothing
// moves when the visitor asks for reduced motion.
(function () {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) return;
  document.documentElement.classList.add('motion');

  // Items that come in one after another, numbered within their group
  var GROUPS = ['.cards', '.points', '.rows', '.principles', '.app-tiers', '.stats', '.steps', '.spec-body > .callout', '.install-cards', '.closing', '.footer-rich'];
  GROUPS.forEach(function (sel) {
    document.querySelectorAll(sel).forEach(function (group) {
      Array.prototype.forEach.call(group.children, function (child, i) {
        child.classList.add('reveal');
        child.style.setProperty('--i', String(Math.min(i, 8)));
      });
    });
  });
  document.querySelectorAll('.spec > h2, .spec-body > p:first-child, .figure-note, .spec-body > .note, .wrapped-fig, .part-head, .net-fig').forEach(function (el) {
    el.classList.add('reveal');
  });
  // Permission pages: each heading with what follows it, and the cards of the index
  document.querySelectorAll('body.doc main h2, body.doc main h2 ~ p, body.doc main h2 ~ ul, body.doc main h2 ~ ol, body.doc main .warn').forEach(function (el) {
    el.classList.add('reveal');
  });
  var cards = document.querySelectorAll('body.doc a.card');
  Array.prototype.forEach.call(cards, function (card, i) {
    card.classList.add('reveal');
    card.style.setProperty('--i', String(Math.min(i, 8)));
  });


  // Numbers count up to their published value, written the way the source wrote it
  function countUp(dt) {
    var text = dt.getAttribute('data-final') || dt.textContent;
    dt.setAttribute('data-final', text);
    var m = /^([\d.]+)(%|M)?$/.exec(text.trim());
    if (!m) return;
    var target = parseFloat(m[1]);
    var decimals = (m[1].split('.')[1] || '').length;
    // The grid next to a percentage lights one dot for each point the number passes
    var dots = m[2] === '%' ? dt.parentNode.querySelectorAll('.waffle circle.on') : [];
    var start = null;
    function frame(t) {
      if (start === null) start = t;
      var k = Math.min(1, (t - start) / 1300);
      var eased = 1 - Math.pow(1 - k, 3);
      var value = target * eased;
      dt.textContent = value.toFixed(decimals) + (m[2] || '');
      for (var i = 0; i < dots.length; i++) dots[i].classList.toggle('lit', i < Math.round(value));
      if (k < 1 && dt.isConnected) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  // Enough of it is in the window, or the window begins inside it: after a jump into the page or
  // with the last lines of a block at the top edge, only a sliver may be there, and it is read
  function isSeen(entry) {
    if (!entry.isIntersecting) return false;
    return entry.boundingClientRect.top < 0 || entry.intersectionRatio >= 0.18 || entry.intersectionRect.height >= 90;
  }
  var STEPS = [];
  for (var n = 0; n <= 18; n++) STEPS.push(n / 100);

  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      var el = entry.target;
      if (isSeen(entry)) {
        el.classList.add('in');
        var dt = el.querySelector && el.querySelector(':scope > dt');
        if (dt && el.classList.contains('stat')) countUp(dt);
        observer.unobserve(el);
      }
    });
  }, { threshold: STEPS, rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.reveal').forEach(function (el) { observer.observe(el); });

  // On paper everything is there at once (style.css), with the numbers at their final value
  window.addEventListener('beforeprint', function () {
    document.querySelectorAll('dt[data-final]').forEach(function (dt) { dt.textContent = dt.getAttribute('data-final'); });
  });
})();

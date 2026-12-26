// Scroll motion for the page: items of a section come in one after another as it scrolls into
// view, once, and then stay. Nothing moves when the visitor asks for reduced motion.
(function () {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) return;
  document.documentElement.classList.add('motion');

  // Items that come in one after another, numbered within their group
  var GROUPS = ['.cards', '.points', '.rows', '.principles', '.app-tiers', '.risk-key', '.steps', '.spec-body > .callout', '.install-cards', '.closing', '.footer-rich'];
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
        observer.unobserve(el);
      }
    });
  }, { threshold: STEPS, rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.reveal').forEach(function (el) { observer.observe(el); });
})();

// Once the page is scrolled, the top bar becomes a small floating bar: the emblem and the
// links, without the name. It eases back at the top of the page.
(function () {
  var bar = document.querySelector('.topbar');
  if (!bar) return;
  var pending = false;
  function update() {
    pending = false;
    bar.classList.toggle('is-compact', window.scrollY > 24);
  }
  window.addEventListener('scroll', function () {
    if (!pending) {
      pending = true;
      window.requestAnimationFrame(update);
    }
  }, { passive: true });
  update();
})();

// On a narrow screen the links that do not fit are behind a Menu button. The links stay the ones
// in the page; without this script the few that fit are shown, and the footer has the rest.
(function () {
  var nav = document.querySelector('.topbar .topnav');
  if (!nav || !nav.querySelector('.optional')) return;
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu-btn';
  button.innerHTML = 'Menu<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M1 4h12M1 10h12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>';
  nav.id = nav.id || 'site-nav';
  button.setAttribute('aria-controls', nav.id);
  function open(yes) {
    nav.classList.toggle('is-open', yes);
    button.setAttribute('aria-expanded', String(yes));
  }
  open(false);
  nav.parentNode.insertBefore(button, nav);
  nav.parentNode.classList.add('has-menu');
  button.addEventListener('click', function () { open(!nav.classList.contains('is-open')); });
  nav.addEventListener('click', function (event) { if (event.target.closest('a')) open(false); });
  document.addEventListener('click', function (event) { if (!nav.contains(event.target) && !button.contains(event.target)) open(false); });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !nav.classList.contains('is-open')) return;
    open(false);
    button.focus();
  });
  // Tabbing past the last link closes it
  nav.addEventListener('focusout', function (event) { if (event.relatedTarget && !nav.contains(event.relatedTarget) && event.relatedTarget !== button) open(false); });
})();

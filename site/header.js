// Once the page is scrolled, the top bar becomes a small floating bar. It eases back at the top.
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

// The Features menu opens and closes without this script; here it also closes when a link in it
// is followed, on a click beside it, on Escape and when the keyboard moves past its last link.
(function () {
  var menu = document.querySelector('.topbar .nav-more');
  if (!menu) return;
  menu.addEventListener('click', function (event) { if (event.target.closest('a')) menu.open = false; });
  document.addEventListener('click', function (event) { if (!menu.contains(event.target)) menu.open = false; });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });
  menu.addEventListener('focusout', function (event) { if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false; });
})();

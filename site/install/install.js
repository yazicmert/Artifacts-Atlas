// The install page: the steps for one download at a time, and the download itself when a visitor
// comes from a download button (download-hold.js leaves the file's name for this tab). Without this
// script every way is on the page, one below the other. Nothing is sent and the system is not looked
// at: without a file or a choice, the Mac's steps come first.
(function () {
  var hold = window.AtlasDownloadHold;
  var ways = Array.prototype.slice.call(document.querySelectorAll('.in-way'));
  var tabs = document.querySelectorAll('.in-tabs a');
  var title = document.getElementById('in-title');
  var lead = document.getElementById('in-lead');

  function wayOf(id) { return ways.filter(function (way) { return way.id === id; })[0]; }

  function show(way) {
    ways.forEach(function (other) { other.classList.toggle('is-on', other === way); });
    tabs.forEach(function (tab) {
      if (way.id.indexOf(tab.hash.slice(1)) === 0) tab.setAttribute('aria-current', 'true');
      else tab.removeAttribute('aria-current');
    });
  }

  // Kept in the address, so the same steps are there after a reload and in a copied link
  function choose(way) {
    show(way);
    try { window.history.replaceState(null, '', '?for=' + way.id); } catch (e) { /* only the address stays */ }
  }

  function thank(way) {
    choose(way);
    title.textContent = 'Thank you for downloading Artifact Atlas';
    lead.textContent = 'Your download is starting. Three steps, and it is open.';
    ways.forEach(function (other) {
      other.querySelector('.in-ask').textContent = other === way ? 'It did not start?' : 'Not downloaded yet?';
    });
  }

  document.addEventListener('click', function (event) {
    var link = event.target.closest && event.target.closest('.in-tabs a, .in-other');
    if (!link || !hold.isPlainClick(event)) return;
    event.preventDefault();
    choose(wayOf(link.hash.slice(1)));
    // The link that was used may be gone with its steps
    if (link.classList.contains('in-other')) title.focus({ preventScroll: true });
  });

  // A download started on this page
  hold.onStart = function (name) {
    thank(ways.filter(function (way) { return way.getAttribute('data-file') === name; })[0]);
    title.focus();
  };

  var asked = new URLSearchParams(window.location.search).get('for') || window.location.hash.slice(1);
  if (wayOf(asked)) show(wayOf(asked));

  // Once: a reload or a way back to this page does not download it again
  var download = hold.takeStarting();
  var way = download && ways.filter(function (w) { return w.getAttribute('data-file') === download.name; })[0];
  if (!way) return;
  thank(way);
  // After the page is shown, so a slow answer never leaves an empty window
  window.setTimeout(function () { window.location.assign(download.href); }, 600);
})();

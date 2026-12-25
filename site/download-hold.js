// Press and hold before a download starts from this page. The links in the page stay plain links
// to the release files, so they work without this script, from the address bar and when copied; a
// program that reads them is not stopped, and the page never says otherwise. Nothing is sent and
// nothing about the visitor is looked at. That the step was passed is kept for this tab only
// (sessionStorage), so it is asked once in a visit. A page beside the install page (data-to-install
// on its script) goes there, and that page starts the download and shows the steps; for that the
// file's name is kept in the same place until it is read, once.
(function (root) {
  var HOLD_MS = 1700;
  // Two presses closer together than this are not made by a hand
  var MIN_GAP_MS = 50;
  var RELEASE_PAGE = 'https://github.com/yazicmert/Artifacts-Atlas/releases/latest';
  var KEPT_AS = 'atlas-download-hold';
  var STARTING = 'atlas-download-starting';

  // ---------- Without the page, so it can be tested ----------

  // The release file a link leads to, or null for any other link (the checksums stay a plain link)
  function downloadOf(href) {
    var prefix = RELEASE_PAGE + '/download/';
    if (typeof href !== 'string' || href.indexOf(prefix) !== 0) return null;
    var name = href.slice(prefix.length);
    if (!/^[\w.-]+\.(dmg|zip|exe)$/.test(name)) return null;
    return { name: name, href: href };
  }

  // A plain click only. Opening in a new tab, saving or copying the link stays the browser's.
  function isPlainClick(event) {
    return !event.defaultPrevented && event.button === 0 &&
      !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  }

  // Simple signs that a program is pressing: the browser says it is driven by one, or the event
  // was made by a script
  function looksAutomated(browser, event) {
    return Boolean((browser && browser.webdriver === true) || (event && event.isTrusted === false));
  }

  // One hold: begun and ended by the same finger, button or key; `by` tells them apart
  function createHold(ms) {
    var by = null;
    var since = 0;
    function progress(now) {
      return by === null ? 0 : Math.max(0, Math.min(1, (now - since) / ms));
    }
    return {
      press: function (source, now) {
        if (by !== null) return false;
        by = source;
        since = now;
        return true;
      },
      progress: progress,
      isDown: function () { return by !== null; },
      // True when this ended a hold; no source ends any
      release: function (source) {
        if (by === null || (source !== undefined && source !== by)) return false;
        by = null;
        return true;
      }
    };
  }

  // The other way: two separate presses, with no time limit between them
  function createTwoPresses() {
    var last = null;
    return {
      press: function (now) {
        if (last === null) {
          last = now;
          return 1;
        }
        return now - last < MIN_GAP_MS ? 1 : 2;
      },
      reset: function () { last = null; }
    };
  }

  // The download another page of this tab asked to start, taken out as it is read
  function takeStarting() {
    var name = null;
    try {
      name = root.sessionStorage.getItem(STARTING);
      root.sessionStorage.removeItem(STARTING);
    } catch (e) { /* storage is off */ }
    return name ? downloadOf(RELEASE_PAGE + '/download/' + name) : null;
  }

  root.AtlasDownloadHold = {
    HOLD_MS: HOLD_MS,
    RELEASE_PAGE: RELEASE_PAGE,
    downloadOf: downloadOf,
    isPlainClick: isPlainClick,
    looksAutomated: looksAutomated,
    createHold: createHold,
    createTwoPresses: createTwoPresses,
    takeStarting: takeStarting,
    // Set by the install page: what it does when a download starts there
    onStart: null
  };

  // ---------- In the page ----------

  if (typeof document === 'undefined') return;
  // Where to is fixed here, never read from the page
  var toInstall = Boolean(document.currentScript && document.currentScript.hasAttribute('data-to-install'));

  // To the install page, which starts this download; false where that cannot be
  function goNext(download) {
    if (!toInstall) return false;
    try { root.sessionStorage.setItem(STARTING, download.name); } catch (e) { return false; }
    root.location.assign('install/');
    return true;
  }

  // Without the dialog element the links stay as they are
  if (typeof HTMLDialogElement !== 'function' || !HTMLDialogElement.prototype.showModal || !root.PointerEvent) return;

  var passed = false;
  try { passed = root.sessionStorage.getItem(KEPT_AS) === 'passed'; } catch (e) { /* storage is off */ }

  var MARKUP =
    '<div class="hold-view" data-view="hold">' +
      '<h2 id="hold-title">Press and hold to download</h2>' +
      '<p class="hold-file" id="hold-file"></p>' +
      '<button type="button" class="hold-btn" aria-describedby="hold-why" aria-label="Press and hold to download">' +
        '<span class="hold-label">Press and hold</span><span class="hold-fill" aria-hidden="true"></span>' +
      '</button>' +
      '<button type="button" class="hold-btn hold-twice" hidden>Press twice</button>' +
      '<p class="hold-hint" role="status"></p>' +
      '<button type="button" class="hold-switch"></button>' +
      '<p class="hold-why" id="hold-why">A small step against automated clicks on this page. It sends nothing.</p>' +
    '</div>' +
    '<div class="hold-view" data-view="done" hidden>' +
      '<h2 tabindex="-1">Your download is starting</h2>' +
      '<p>If it does not start, use this link:<br /><a class="hold-link"></a></p>' +
      '<button type="button" class="btn hold-done">Done</button>' +
    '</div>' +
    '<div class="hold-view" data-view="release" hidden>' +
      '<h2 tabindex="-1">Get it from the release page</h2>' +
      '<p>That press looked like it came from a program, so the download was not started here. The same file is on the release page.</p>' +
      '<a class="btn primary" href="' + RELEASE_PAGE + '">Open the release page</a>' +
    '</div>' +
    '<button type="button" class="hold-close" aria-label="Close">' +
      '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>' +
    '</button>';

  var HINT = 'It takes about two seconds.';
  var HINT_HOLDING = 'Keep holding. The download starts when the button is full.';
  var HINT_EARLY = 'Let go a little early. Press again and keep holding until the button is full, or press twice instead.';
  var HINT_TWICE = 'Two separate presses. Take as long as you like.';
  var HINT_ONCE_MORE = 'Once more, and the download starts.';

  var ui = null;

  function build() {
    var dialog = document.createElement('dialog');
    dialog.className = 'hold-dialog';
    dialog.innerHTML = MARKUP;
    document.body.appendChild(dialog);
    var find = function (sel) { return dialog.querySelector(sel); };

    var button = find('.hold-btn');
    var label = find('.hold-label');
    var fill = find('.hold-fill');
    var twice = find('.hold-twice');
    var hint = find('.hold-hint');
    var other = find('.hold-switch');
    var hold = createHold(HOLD_MS);
    var presses = createTwoPresses();
    var page = document.documentElement;
    var file = null;
    var opener = null;
    var frame = 0;
    // The key that filled the button may still be down when the next view is shown
    var keyDown = false;

    function show(view) {
      dialog.querySelectorAll('.hold-view').forEach(function (el) {
        el.hidden = el.getAttribute('data-view') !== view;
      });
      var heading = find('[data-view="' + view + '"] h2');
      if (!heading.id) heading.id = 'hold-title-' + view;
      dialog.setAttribute('aria-labelledby', heading.id);
      if (view !== 'hold') heading.focus();
    }

    function setLabel(text) {
      label.textContent = text;
      fill.setAttribute('data-label', text);
    }

    function draw(share) {
      // Asked for less motion: the button fills in quarters instead of sweeping
      var still = root.matchMedia('(prefers-reduced-motion: reduce)').matches;
      button.style.setProperty('--held', String(still ? Math.floor(share * 4) / 4 : share));
    }

    function useTwice(on) {
      stop();
      presses.reset();
      button.hidden = on;
      twice.hidden = !on;
      twice.textContent = 'Press twice';
      find('#hold-title').textContent = on ? 'Press twice to download' : 'Press and hold to download';
      other.textContent = on ? 'Press and hold instead' : 'Can’t hold it? Press twice instead';
      hint.textContent = on ? HINT_TWICE : HINT;
    }

    function stop() {
      root.cancelAnimationFrame(frame);
      hold.release();
      button.classList.remove('is-held');
      setLabel('Press and hold');
      draw(0);
    }

    function letGo(source) {
      if (!hold.release(source)) return;
      stop();
      hint.textContent = HINT_EARLY;
    }

    function tick() {
      var share = hold.progress(root.performance.now());
      draw(share);
      if (share >= 1) finish();
      else frame = root.requestAnimationFrame(tick);
    }

    function begin(source, event) {
      if (looksAutomated(root.navigator, event)) return toReleasePage();
      if (!hold.press(source, root.performance.now())) return;
      button.classList.add('is-held');
      setLabel('Keep holding');
      hint.textContent = HINT_HOLDING;
      frame = root.requestAnimationFrame(tick);
    }

    function toReleasePage() {
      stop();
      show('release');
    }

    function finish() {
      stop();
      passed = true;
      try { root.sessionStorage.setItem(KEPT_AS, 'passed'); } catch (e) { /* asked again on the next page */ }
      markLinks();
      // Closed as the page is left: a way back to it does not find the dialog open
      if (goNext(file)) return dialog.close();
      var started = root.AtlasDownloadHold.onStart;
      if (started) {
        opener = null;
        dialog.close();
        started(file.name);
      } else show('done');
      root.location.assign(file.href);
    }

    function pressOfTwo(event) {
      if (looksAutomated(root.navigator, event)) return toReleasePage();
      if (presses.press(root.performance.now()) === 2) return finish();
      twice.textContent = 'Press once more';
      hint.textContent = HINT_ONCE_MORE;
    }

    // Mouse, pen and touch. The pointer is captured, so a hand that shakes or slides does not lose it.
    button.addEventListener('pointerdown', function (event) {
      if (!event.isPrimary || event.button !== 0) return;
      try { button.setPointerCapture(event.pointerId); } catch (e) { /* a script's event has no pointer */ }
      begin('pointer', event);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (type) {
      button.addEventListener(type, function () { letGo('pointer'); });
    });
    // A long touch would otherwise select text, open a menu or scroll
    button.addEventListener('touchstart', function (event) { event.preventDefault(); }, { passive: false });
    dialog.addEventListener('contextmenu', function (event) {
      if (event.target.closest('.hold-btn')) event.preventDefault();
    });

    // Keyboard: Space or Enter. The key that opened the dialog may still be down: only a new press counts.
    dialog.addEventListener('keydown', function (event) {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (event.repeat) return event.preventDefault();
      keyDown = true;
      if (event.target !== button) return;
      event.preventDefault();
      begin('key:' + event.key, event);
    });
    dialog.addEventListener('keyup', function (event) {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      keyDown = false;
      if (event.target === button) event.preventDefault();
      letGo('key:' + event.key);
    });
    button.addEventListener('blur', function () { letGo(); });
    root.addEventListener('blur', function () { letGo(); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) letGo(); });

    // A click with no finger, button or key behind it: a screen reader or voice control, which
    // cannot hold. It counts as the first of two presses.
    button.addEventListener('click', function (event) {
      if (event.detail !== 0 || keyDown) return;
      if (looksAutomated(root.navigator, event)) return toReleasePage();
      useTwice(true);
      twice.focus();
      pressOfTwo(event);
    });

    twice.addEventListener('click', pressOfTwo);
    other.addEventListener('click', function () {
      var on = twice.hidden;
      useTwice(on);
      (on ? twice : button).focus();
    });

    find('.hold-done').addEventListener('click', function () { dialog.close(); });
    find('.hold-close').addEventListener('click', function () { dialog.close(); });
    // Beside the dialog: only when the press began there too, not when a hold ends there
    var beganBeside = false;
    dialog.addEventListener('pointerdown', function (event) { beganBeside = event.target === dialog; });
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog && beganBeside) dialog.close();
    });
    dialog.addEventListener('close', function () {
      stop();
      page.classList.remove('hold-open');
      page.style.removeProperty('--hold-gutter');
      if (opener) opener.focus({ preventScroll: true });
      opener = null;
    });

    return {
      open: function (link, download) {
        file = download;
        opener = link;
        keyDown = false;
        find('.hold-file').textContent = download.name;
        var direct = find('.hold-link');
        direct.href = download.href;
        direct.textContent = download.name;
        useTwice(false);
        show('hold');
        dialog.showModal();
        // The page behind stays where it is, and keeps its width when its scroll bar goes
        page.style.setProperty('--hold-gutter', root.innerWidth - page.clientWidth + 'px');
        page.classList.add('hold-open');
        if (looksAutomated(root.navigator)) toReleasePage();
        else button.focus();
      }
    };
  }

  // Told to screen readers: this link opens a dialog first
  function markLinks() {
    document.querySelectorAll('a[href]').forEach(function (link) {
      if (!downloadOf(link.href)) return;
      if (passed) link.removeAttribute('aria-haspopup');
      else link.setAttribute('aria-haspopup', 'dialog');
    });
  }
  markLinks();

  document.addEventListener('click', function (event) {
    if (!isPlainClick(event) || !event.target.closest) return;
    var link = event.target.closest('a[href]');
    var download = link && downloadOf(link.href);
    if (!download) return;
    if (passed) {
      if (goNext(download)) event.preventDefault();
      else if (root.AtlasDownloadHold.onStart) root.AtlasDownloadHold.onStart(download.name);
      return;
    }
    // Opened first, so a page where the dialog cannot open keeps its plain link
    ui = ui || build();
    ui.open(link, download);
    event.preventDefault();
  });
})(globalThis);

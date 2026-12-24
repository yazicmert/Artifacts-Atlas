// The Feedback page: a few answers become an email the visitor reads and sends. Everything stays
// in the page: nothing is sent, kept or loaded from here.
(function () {
  var MAX_ADDRESS = 1900;
  // Written here and never read from the page: what opens is always an email to this address
  var TO = 'teams@muzaffermertyazici.engineer';

  /** The visitor's answers as the text of an email: only what they chose or wrote. */
  function answerText(a) {
    var lines = ['Hello,', '', 'How Artifact Atlas works for me:', ''];
    var add = function (label, value) { if (value) lines.push(label + ': ' + value); };
    add('Why I tried it', a.why.join(', '));
    add('AI tools I use', a.tools.join(', '));
    add('How much it found', a.size);
    add('What helped most', a.best);
    add('Would I open it again next month', a.again);
    if (a.stopped) lines.push('', 'What stopped me or felt unsafe:', a.stopped);
    if (a.expected) lines.push('', 'What I expected but did not find:', a.expected);
    // Said only by the box: without this line the answers are counted in nothing that is published
    if (a.publish) lines.push('', 'You may count my choices in totals you publish, without my name.');
    return lines.join('\n') + '\n';
  }

  /** The address that opens the visitor's own mail app, or null when the text is too long for one. */
  function mailAddress(text) {
    var address = 'mailto:' + TO + '?subject=' + encodeURIComponent('Artifact Atlas feedback') + '&body=' + encodeURIComponent(text.replace(/\n/g, '\r\n'));
    return address.length <= MAX_ADDRESS ? address : null;
  }

  window.FEEDBACK_PAGE = { answerText: answerText, mailAddress: mailAddress };

  if (typeof document === 'undefined') return;
  var form = document.getElementById('fb-form');
  if (!form) return;
  document.documentElement.classList.add('tm-live');
  var text = document.getElementById('fb-text');
  var said = document.getElementById('fb-said');
  var touched = false;
  var made = '';

  function picked(name) {
    return Array.prototype.map.call(form.querySelectorAll('input[name="' + name + '"]:checked'), function (i) { return i.value; });
  }
  function written(id) { return document.getElementById(id).value.trim(); }
  function answers() {
    return { why: picked('why'), tools: picked('tools'), size: picked('size')[0], best: picked('best')[0],
      again: picked('again')[0], stopped: written('fb-stopped'), expected: written('fb-expected'), publish: document.getElementById('fb-publish').checked };
  }
  function drawText() {
    // Words the visitor changed in the text are theirs: later choices leave them alone
    if (!touched) text.value = made = answerText(answers());
    said.textContent = '';
  }
  form.addEventListener('input', function (event) {
    if (event.target === text) touched = true;
    else drawText();
  });
  form.addEventListener('submit', function (event) { event.preventDefault(); });
  document.getElementById('fb-again').addEventListener('click', function () { touched = false; drawText(); text.focus(); });
  document.getElementById('fb-send').addEventListener('click', function () {
    var address = mailAddress(text.value);
    if (!address) {
      said.textContent = 'This is too long to hand to a mail app. Copy the text and paste it into an email to ' + TO + '.';
      return;
    }
    window.location.href = address;
    said.textContent = 'Your mail app should open with this text. If it does not, copy the text and write to ' + TO + '.';
  });
  document.getElementById('fb-copy').addEventListener('click', function () {
    var done = function () { said.textContent = 'Copied. Paste it into an email to ' + TO + '.'; };
    var failed = function () { text.focus(); text.select(); said.textContent = 'Could not copy. The text is selected: copy it yourself.'; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text.value).then(done, failed);
    else failed();
  });
  // Coming back to the page or loading it again, a browser puts back what was ticked and written,
  // before this ran or after it. Words that are not the ones made here are the visitor's.
  function start() {
    touched = text.value !== '' && text.value !== made && text.value !== answerText(answers());
    drawText();
  }
  window.addEventListener('pageshow', start);
  start();
})();

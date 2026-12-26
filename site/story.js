// "One prompt, and what it leaves behind": a conversation with a coding assistant on the left,
// the files it leaves on disk on the right. It plays by itself, once, when enough of it is on
// screen; the page scrolls past it freely. An illustration with example numbers. With reduced
// motion, or on paper, it shows its final state.
(function () {
  var root = document.getElementById('story');
  if (!root) return;
  var chat = root.querySelector('.story-chat');
  var disk = root.querySelector('.story-disk-list');
  var total = root.querySelector('.story-total');
  var beyond = root.querySelector('.story-beyond');
  var again = root.querySelector('.story-again');

  // A file: its group, path, how many files, bytes, whether it is code the AI wrote, and what stands
  // in place of the numbers. npm's packages are npm's, so they are named and not counted.
  var STEPS = [
    { who: 'you', text: 'Add a checkout page with tests.' },
    { who: 'ai', text: 'I’ll create the page, install the payment library and add tests.' },
    { who: 'tool', text: 'Write src/checkout/page.tsx', files: [['project', 'src/checkout/page.tsx', 1, 6200, true]] },
    { who: 'tool', text: 'Run npm install', files: [['project', 'node_modules/', 0, 0, false, 'npm’s packages']] },
    { who: 'tool', text: 'Write tests/checkout.test.ts', files: [['project', 'tests/checkout.test.ts', 1, 3100, true]] },
    { who: 'tool', text: 'Run npm test' },
    { who: 'tool', text: 'Take screenshots of the page', files: [['outside', '/tmp/checkout-screens/', 14, 9600000]] },
    { who: 'ai', text: 'Done. The page and its tests pass.', files: [['kept', '~/.claude/projects/shop/session.jsonl', 1, 2300000], ['kept', '~/.claude/file-history/', 3, 12000], ['kept', '~/.claude/shell-snapshots/', 6, 48000]] }
  ];
  var GROUPS = [['project', 'In your project'], ['outside', 'Outside your projects'], ['kept', 'Kept by the assistant']];

  function fmt(b) {
    if (b >= 1e9) return (b / 1e9).toFixed(1) + ' GB';
    if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
    if (b >= 1e3) return Math.round(b / 1e3) + ' KB';
    return b + ' B';
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Everything is built once; scrolling only shows and hides it
  var groupEls = {};
  GROUPS.forEach(function (g) {
    var box = el('div', 'story-group');
    box.appendChild(el('div', 'story-group-title', g[1]));
    disk.appendChild(box);
    groupEls[g[0]] = box;
  });
  var beats = []; // one per thing that appears, in order
  STEPS.forEach(function (s) {
    var bubble = el('div', 'story-msg ' + s.who);
    if (s.who === 'tool') bubble.appendChild(el('span', 'story-tool-dot'));
    bubble.appendChild(document.createTextNode(s.text));
    chat.appendChild(bubble);
    beats.push({ node: bubble, wait: s.who === 'tool' ? 520 : 900 });
    (s.files || []).forEach(function (f) {
      var row = el('div', 'story-file');
      row.appendChild(el('span', 'story-path', f[1]));
      row.appendChild(el('span', 'story-size', f[5] || (f[2] > 1 ? f[2].toLocaleString('en-US') + ' files · ' : '') + fmt(f[3])));
      groupEls[f[0]].appendChild(row);
      beats.push({ node: row, file: f, wait: 340 });
    });
  });

  var shown = -1;
  function render(count) {
    if (count === shown) return;
    shown = count;
    var files = 0;
    var bytes = 0;
    var code = 0;
    var codeBytes = 0;
    var groupsOn = {};
    beats.forEach(function (b, i) {
      var on = i < count;
      b.node.classList.toggle('on', on);
      if (on && b.file) {
        files += b.file[2];
        bytes += b.file[3];
        if (b.file[4]) {
          code += 1;
          codeBytes += b.file[3];
        }
        groupsOn[b.file[0]] = true;
      }
    });
    GROUPS.forEach(function (g) { groupEls[g[0]].classList.toggle('on', !!groupsOn[g[0]]); });
    total.textContent = '1 prompt' + (files ? ' · ' + files.toLocaleString('en-US') + (files === 1 ? ' file · ' : ' files · ') + fmt(bytes) : '');
    var done = count >= beats.length;
    root.classList.toggle('done', done);
    // Written once, by the first render, and only hidden while it plays: so its lines keep their place
    if (done) beyond.textContent = 'The code it wrote: ' + code + ' files, ' + fmt(codeBytes) + '. Everything else came with it.';
  }

  // Its place is taken from the start, whatever is shown of it
  render(beats.length);
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) {
    again.hidden = true;
    return;
  }

  var timer = 0;
  function play() {
    window.clearTimeout(timer);
    render(1);
    (function next() {
      if (shown >= beats.length) return;
      timer = window.setTimeout(function () {
        render(shown + 1);
        next();
      }, beats[shown].wait);
    })();
  }
  render(1);
  var observer = new IntersectionObserver(function (entries) {
    if (!entries[entries.length - 1].isIntersecting) return;
    observer.disconnect();
    play();
  }, { threshold: 0.3 });
  observer.observe(root.querySelector('.story-stage'));
  again.addEventListener('click', play);
  // On paper nothing plays: the finished picture
  window.addEventListener('beforeprint', function () {
    window.clearTimeout(timer);
    render(beats.length);
  });
})();

// A command's text as words and operators, the way a POSIX shell splits it, with nothing expanded.
//
// A word is `safe` only when it holds no expansion (`$`, backticks, a glob, braces, a `~` that
// cannot be expanded): only safe words are ever read as paths.

const SPACE = new Set([' ', '\t', '\r']);
const ENDS_WORD = new Set([...SPACE, '|', '&', ';', '(', ')', '<', '>', '\n']);
const GLOB = new Set(['*', '?', '[', '{', '}']);
const CLOSES = { '(': ')', '{': '}' };

// Redirections, with an optional file descriptor number in front
const REDIRECT = /^(\d*)(&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/;
const TWO_SIGNS = { '&&': '&&', '||': '||', '|&': '|', ';;': ';' };
const ONE_SIGN = new Set(['|', '&', ';', '(', ')']);

class Tokenizer {
  constructor(src, homeDir) {
    this.src = src;
    this.end = src.length;
    this.homeDir = homeDir;
    this.i = 0;
    this.tokens = [];
    this.heredocs = [];
  }

  read() {
    while (this.i < this.end) {
      if (!this.skipBlank() && !this.readNewline() && !this.readRedirect() && !this.readOperator()) this.readWord();
    }
    return this.tokens;
  }

  /** The text up to the next `mark`, or all that is left; goes on after it. */
  upTo(mark) {
    const at = this.src.indexOf(mark, this.i);
    const text = this.src.slice(this.i, at === -1 ? this.end : at);
    this.i = at === -1 ? this.end : at + 1;
    return text;
  }

  /** A space, a line that goes on in the next one, or a comment. */
  skipBlank() {
    const c = this.src[this.i];
    if (SPACE.has(c)) this.i += 1;
    else if (c === '\\' && this.src[this.i + 1] === '\n') this.i += 2;
    else if (c === '#') {
      const end = this.src.indexOf('\n', this.i);
      this.i = end === -1 ? this.end : end;
    } else return false;
    return true;
  }

  readNewline() {
    if (this.src[this.i] !== '\n') return false;
    this.tokens.push({ op: '\n' });
    this.i += 1;
    // The bodies of the here-documents of this line follow, in order
    for (const heredoc of this.heredocs) this.skipHeredocBody(heredoc);
    this.heredocs = [];
    return true;
  }

  skipHeredocBody({ delimiter, stripTabs }) {
    while (this.i < this.end) {
      const line = this.upTo('\n');
      const text = stripTabs ? line.replace(/^\t+/, '') : line;
      if (text === delimiter || text === `${delimiter}\r`) return;
    }
  }

  readRedirect() {
    const found = REDIRECT.exec(this.src.slice(this.i, this.i + 8));
    if (!found) return false;
    this.i += found[0].length;
    if (found[2] === '<<' || found[2] === '<<-') {
      const delimiter = this.readDelimiter();
      if (delimiter) this.heredocs.push({ delimiter, stripTabs: found[2] === '<<-' });
      this.tokens.push({ redirect: 'heredoc' });
    } else this.tokens.push({ redirect: found[2] });
    return true;
  }

  /** The word after `<<`, with its quotes removed. */
  readDelimiter() {
    while (SPACE.has(this.src[this.i])) this.i += 1;
    let delimiter = '';
    while (this.i < this.end && !ENDS_WORD.has(this.src[this.i])) {
      const c = this.src[this.i];
      this.i += 1;
      if (c === "'" || c === '"') delimiter += this.upTo(c);
      else if (c === '\\') delimiter += this.escaped();
      else delimiter += c;
    }
    return delimiter;
  }

  readOperator() {
    const two = this.src.slice(this.i, this.i + 2);
    if (Object.hasOwn(TWO_SIGNS, two)) {
      this.tokens.push({ op: TWO_SIGNS[two] });
      this.i += 2;
      return true;
    }
    if (!ONE_SIGN.has(two[0])) return false;
    this.tokens.push({ op: two[0] });
    this.i += 1;
    return true;
  }

  readWord() {
    const token = { word: '', safe: true, quoted: false };
    if (this.src[this.i] === '~') this.readTilde(token);
    while (this.i < this.end && !ENDS_WORD.has(this.src[this.i])) {
      const c = this.src[this.i];
      if (c === '$' || c === '`') {
        token.safe = false;
        this.skipExpansion();
        continue;
      }
      this.i += 1;
      if (c === "'") {
        token.quoted = true;
        token.word += this.upTo("'");
      } else if (c === '"') this.readDoubleQuoted(token);
      else if (c === '\\') token.word += this.escaped();
      else {
        if (GLOB.has(c)) token.safe = false;
        token.word += c;
      }
    }
    this.tokens.push(token);
  }

  /** Only `~` and `~/...` can be expanded, and only when the home folder is known. */
  readTilde(token) {
    const next = this.src[this.i + 1];
    const own = next === undefined || next === '/' || ENDS_WORD.has(next);
    token.safe = Boolean(own && this.homeDir);
    token.word = token.safe ? this.homeDir : '~';
    this.i += 1;
  }

  readDoubleQuoted(token) {
    token.quoted = true;
    while (this.i < this.end && this.src[this.i] !== '"') {
      const c = this.src[this.i];
      if (c === '$' || c === '`') {
        token.safe = false;
        this.skipExpansion();
        continue;
      }
      this.i += 1;
      token.word += c === '\\' && /["\\$`\n]/.test(this.src[this.i] || '') ? this.escaped() : c;
    }
    this.i += 1;
  }

  /** The letter after a backslash; the end of a line is left out with it. */
  escaped() {
    const c = this.src[this.i] || '';
    this.i += 1;
    return c === '\n' ? '' : c;
  }

  /** `$NAME`, `$(...)`, `${...}` or a backtick span; the word that holds it is never a path. */
  skipExpansion() {
    const open = this.src[this.i + 1];
    if (this.src[this.i] === '`') {
      this.i += 1;
      this.upTo('`');
    } else if (open === '(' || open === '{') this.skipBrackets(open, CLOSES[open]);
    else {
      const name = /[A-Za-z0-9_]*[@*#?$!-]?/y;
      name.lastIndex = this.i + 1;
      this.i += 1 + name.exec(this.src)[0].length;
    }
  }

  skipBrackets(open, close) {
    let depth = 0;
    this.i += 1;
    while (this.i < this.end) {
      const c = this.src[this.i];
      this.i += c === '\\' ? 2 : 1;
      if (c === "'") this.upTo("'");
      else if (c === open) depth += 1;
      else if (c === close) depth -= 1;
      if (depth === 0) return;
    }
  }
}

export const tokenize = (src, homeDir = null) => new Tokenizer(src, homeDir).read();

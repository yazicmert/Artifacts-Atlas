/** Files that hold keys, passwords or sign-ins, by their name and folder. None of them is opened. */

/** These are protected wherever they are, also in a cache, a log or a temp folder. */
const CREDENTIAL_NAMES = [
  /^\.env(\..+)?$/,
  /\.(pem|key|p12|pfx|keystore|jks|env|tfvars|kdbx|ovpn)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
  /^\.(netrc|npmrc|pypirc|git-credentials|pgpass|htpasswd|dockercfg)$/,
  // Sign-in files of AI tools: Claude Code's .credentials.json, Codex's auth.json, OAuth tokens
  /^\.credentials(\.json)?$/,
  /^(credentials|secrets?)(\.(json|ya?ml|toml|ini|txt|xml|csv))?$/,
  /^auth\.json$/,
  /^oauth[_-]?(creds|credentials|tokens?)(\.json)?$/
];

// Hugging Face's sign-in lies beside its cache
const CREDENTIAL_PLACE = /\/\.ssh\/|\/huggingface\/(?:token|stored_tokens)$/;

/** More names that may be such files, for never showing their text; they change no label. */
const LIKELY_NAMES = [
  /^\.claude\.json/,
  // MCP servers are often set up with their keys written in
  /^\.?(mcp|mcp_config|claude_desktop_config)\.json$/,
  /^(credentials|secrets?)\.[a-z0-9]+$/,
  /\.(asc|gpg)$/,
  /^id_[a-z0-9]+$/,
  /service[_-]?account.*\.json$/
];

const nameOf = (lowerPath) => lowerPath.slice(lowerPath.lastIndexOf('/') + 1);

/** For a '/'-separated lower-case path: whether it is a key, a password file or a sign-in. */
export function isCredential(lowerPath) {
  const name = nameOf(lowerPath);
  return CREDENTIAL_NAMES.some((rx) => rx.test(name)) || CREDENTIAL_PLACE.test(lowerPath);
}

/** Whether a file's name or folder says it may hold keys, passwords or sign-ins. */
export function holdsSecrets(filePath) {
  const key = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  return isCredential(key) || LIKELY_NAMES.some((rx) => rx.test(nameOf(key)));
}

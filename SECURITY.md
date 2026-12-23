# Security

Artifact Atlas reads people's files and can move them, so security reports are welcome and taken seriously.

## Reporting a problem

Please report privately through [GitHub's security advisories](https://github.com/yazicmert/Artifacts-Atlas/security/advisories/new) rather than in a public issue. Include the version, the system, and the steps that show the problem. You will get an answer as soon as possible, and credit in the release notes if you would like it.

## What matters most

- Anything that makes the app read outside the folders it was allowed to, follow a link outside them, or start a program it scanned.
- Anything that moves or deletes a file without the Quarantine and the confirmations described in [AGENTS.md](AGENTS.md).
- Anything that lets a web page, another user of the computer or a program without access to your files use the app's local interface. The interface answers only to a key made at every start, which the app gives to its own window. A program that runs as you and can already read your files is outside what that key can keep out.
- Anything that sends data off the computer, or installs an update that was not checked. On a Mac an update must be signed by the same developer as every release; the Windows app has no certificate yet, so there the published SHA-256 is the check.

## Supported versions

Fixes go into the latest release. The app updates itself, so please update before reporting.

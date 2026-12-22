# Windows packaging

For maintainers. `README.txt` in this folder is the user's readme, shipped in the ZIP and
installed with the app.

| File | What it is |
| --- | --- |
| `Launcher.cs` | `ArtifactAtlas.exe`, compiled by `scripts/package-windows.ps1` with the C# compiler that ships with Windows (keep it to C# 5). |
| `Backend.cs` | The Node.js backend it starts, and the lines the two exchange (`src/ui/shell-bridge.js`). |
| `Taskbar.cs` | The window's own place in the taskbar, the jump list and the dot for a new version. Never change `AppId`. |
| `Tray.cs` | The summary beside the clock, drawn like the Mac's menu bar summary. |
| `ArtifactAtlas.ico` | The program's icon. |
| `ArtifactAtlas.iss` | The installer, built with Inno Setup 6 by `scripts/package-windows-installer.ps1`. |
| `README.txt` | The user's readme. |

## Build

On Windows 10 or 11:

```powershell
./scripts/package-windows.ps1            # dist\ArtifactAtlas\, the ZIP and SHA256SUMS-Windows.txt
./scripts/verify-windows-bundle.ps1      # extracts the ZIP and checks it end to end
./scripts/package-windows-installer.ps1  # dist\ArtifactAtlas-Windows-Setup.exe from the same folder
./scripts/test-windows-installer.ps1     # installs silently, checks, updates in place, uninstalls
```

The installer needs [Inno Setup 6](https://jrsoftware.org/isinfo.php) at build time only.
GitHub's Windows runners have it (`windows-latest` lists InnoSetup in its image readme);
elsewhere install it or set `ISCC` to the path of `ISCC.exe`.

## The installer

- Per user, no administrator rights (`PrivilegesRequired=lowest`): the app goes into
  `%LOCALAPPDATA%\Programs\ArtifactAtlas`, the folder the in-app updater installs into
  when the running copy's folder cannot be written (`src/platform/self-update-windows.js`).
- A Start Menu shortcut (and a desktop one if the user ticks it), and an uninstall entry
  under `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{F2973FD4-72F3-4DB3-8417-C147B86E457A}_is1`.
  Never change the `AppId`: Windows finds the installed copy by it, and a test checks it
  against `WINDOWS_UNINSTALL_KEY`.
- It installs exactly the entries the updater replaces (`WINDOWS_INSTALL_ENTRIES`). The
  in-app update of an installed copy works as for the ZIP: in place, keeping the uninstaller
  (`unins000.exe`, `unins000.dat`), and it sets the entry's `DisplayVersion` to the new version.
- Uninstalling removes the app's folder, its shortcuts and its entry. The user's data
  (`%LOCALAPPDATA%\ArtifactAtlas`: settings, index, Quarantine) is a different folder and is
  left alone.
- It asks to close a running copy first (the launcher's `Local\ArtifactAtlasDesktop` mutex).

## Code signing (off until set up)

`ArtifactAtlas.exe` and the installer can be signed with Authenticode by
[Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/quickstart) (formerly
Trusted Signing) through its official action,
[`azure/artifact-signing-action`](https://github.com/Azure/artifact-signing-action). Only the
manually started workflows do it, **Publish Verified Release** (`macos-release.yml`) and
**Check macOS & Windows Signing** (`macos-signing-check.yml`), never a push or pull request
build, as with the Apple secrets. While none of the secrets below is set, the release is built
unsigned with a notice and the check workflow's Windows job skips; if only some are set, both
stop and name the missing ones.

The release signs `ArtifactAtlas.exe` first, zips the folder again, builds the installer from
it, signs the installer, then writes the SHA-256 list, so the ZIP, the installed copy and the
installer all carry the signature and the published digests are those of the signed files.
Signatures are timestamped (`http://timestamp.acs.microsoft.com`), so they stay valid after
the short-lived certificate expires. The uninstaller inside the installer is not signed
separately.

### What the owner must set up

1. **An Azure subscription** with a billing account. For an individual developer the billing
   account's type must be *Individual*, and its legal name and sold-to address must match the
   government ID used below.
2. **Eligibility.** Public Trust certificates (the kind Windows trusts) are issued to
   organizations in the United States, Canada, the European Union, the United Kingdom,
   Australia, New Zealand, Japan, South Korea, Singapore, Switzerland, Norway and Israel, and
   to individual developers in the United States or Canada (Microsoft's Artifact Signing
   quickstart). Check this first; if it does not fit, see *Without Azure* below.
3. **Register the resource provider** `Microsoft.CodeSigning` on the subscription
   (portal: Subscription → Resource providers; or `az provider register --namespace "Microsoft.CodeSigning"`).
4. **Create an Artifact Signing account** (Basic SKU is enough) in a region; note the
   region's endpoint, such as `https://eus.codesigning.azure.net/` for East US
   (`https://weu.codesigning.azure.net/` West Europe, `https://neu.codesigning.azure.net/`
   North Europe; the quickstart lists all).
5. **Identity validation.** Give yourself the *Artifact Signing Identity Verifier* role on
   the account, then in the portal (only there) open the account → Identity validations →
   *New identity* → **Public**, as an Individual or an Organization, and complete Microsoft's
   verification. Wait until it is *Completed*.
6. **Create a certificate profile** of type **Public Trust** on that identity validation.
7. **An app registration for GitHub Actions** in Microsoft Entra ID, with a client secret.
   Give it the *Artifact Signing Certificate Profile Signer* role on the certificate profile
   (or the account). Note the client secret's expiry date and renew it before then.
8. **Add the repository secrets** (GitHub → Settings → Secrets and variables → Actions →
   *New repository secret*). Names only here; never put their values in a file, an issue or
   a commit:

   | Secret | Value |
   | --- | --- |
   | `WINDOWS_SIGNING_TENANT_ID` | The Entra ID tenant (directory) ID. |
   | `WINDOWS_SIGNING_CLIENT_ID` | The app registration's client (application) ID. |
   | `WINDOWS_SIGNING_CLIENT_SECRET` | The app registration's client secret value. |
   | `WINDOWS_SIGNING_ENDPOINT` | The account's regional endpoint, such as `https://eus.codesigning.azure.net/`. |
   | `WINDOWS_SIGNING_ACCOUNT` | The Artifact Signing account's name. |
   | `WINDOWS_SIGNING_PROFILE` | The certificate profile's name. |

9. **Run Check macOS & Windows Signing** (Actions → the workflow → *Run workflow*). Its
   Windows job signs both files, checks the signatures and timestamps, installs and removes
   the app, and publishes nothing. Then run the release as usual; its notes then say the
   Windows downloads are signed.

A new signature has no reputation with Microsoft Defender SmartScreen yet, so Windows may
still ask once on the first downloads after signing starts; that wears off as the signed
files are downloaded.

The action also supports OpenID Connect (no client secret, through `azure/login`); switching
to it needs `id-token: write` on the Windows jobs and a federated credential on the app
registration, and is not wired here.

### Without Azure

`signtool` with a code-signing certificate from a certificate authority is the alternative.
Since June 2023 the private key of such certificates must stay in a hardware token or a
cloud HSM, so it cannot simply be stored as a GitHub secret; wiring it up depends on the
provider's own signing tool and is not done here.

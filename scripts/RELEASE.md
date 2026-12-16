# Flow Atelier release checks

The candidate lives on a release branch. A push to such a branch tests the
build and uploads temporary CI artifacts. A version tag also starts the
PyPI and GitHub publishing jobs. Keep the tag on hold until the release owner
accepts the binaries, the candidate screenshots and the rollback plan.
The preview runner pin comes from the exact tested public commit.

## Rebuild from the candidate commit

Use a clean clone, Bash, Git, OpenSSL, uv, Python 3.13 and Node 22. Run
from the root. Save the commit ID, OS, compiler and tool versions with the
test output. On Apple Silicon, use the Mac setup below to reproduce the exact
packaging runtime. Never test a runner on a personal account during a build.

```sh
git rev-parse HEAD
uv sync --locked --dev
uv run --locked ruff check .
uv run --locked pytest -rs
npm ci --prefix frontend
npm --prefix frontend test
npm --prefix frontend run build
diff -qr flow_atelier/dist frontend/dist
bash scripts/build_docs.sh --strict
uv build
uv run --no-project --python 3.13 python scripts/check_sdist.py dist/*.tar.gz
uv run --locked python scripts/build_binary.py
uv run --locked python scripts/release_smoke.py dist/atelier
frontend/node_modules/.bin/playwright install chromium
node frontend/scripts/browser-smoke.mjs dist/atelier
```

Use an empty distribution directory. The archive check compares every file and
executable bit with `git archive HEAD` and requires the generated `PKG-INFO`.
A clean Git status alone cannot detect extra files from a documentation cache.
Investigate any differences before uploading a source package.

The default Mac build verifies an ad hoc signature. Windows produces
`dist/atelier.exe` and needs Bash on PATH. The artifact check verifies the
simulated demo, real shell failure, resume and repeat, history preview,
local runner eligibility, TLS pairing, served CSS/JS and the packaged ACP client
with a local scripted response. Use the project or installed wheel's Python
for the smoke test. The build checks the embedded license files and excludes
local installer and cache records from Flow Atelier's distribution metadata.
CI runs the browser check on the wheel. For an upgrade, run
`uv run --locked python scripts/upgrade_smoke.py /path/to/0.14.1/atelier dist/atelier`.
It copies a disposable legacy run back from the archive and opens it in
the old CLI. Preserve both user histories when rolling back. Stop running
jobs and scheduling first. Never overlay existing flows or migrate during
a rollback. Keep a copy of the old binary and verify it against its release
checksums before restoring it.

## Check Mac startup before selecting a release binary

The Mac **binary** job uses uv 0.13.12 and its 20261201 CPython 3.13.18
distribution. The other build jobs and the runner installer remain independent.
[The December 8 distribution change](https://github.com/astral-sh/python-build-standalone/releases/tag/20261208)
moved many standard library modules into shared extensions.
[PyInstaller one-file mode](https://pyinstaller.org/en/stable/operating-mode.html#how-the-one-file-program-works)
extracts support files at launch. Test a downloaded binary on an ordinary Mac
as well as on the build runner.

On an Apple M5 with macOS 26.5.2, three runs per build measured median times
for the version command, setup, first run and first output **together**.
The 20261215 runtime took 31.88 s locally and 32.17 s from CI. With the same
source, Python patch and PyInstaller version, 20261201 took 4.71 s.
The public 0.14.1 baseline took 4.70 s. Times on a fresh signed installation
may differ. The folder experiment took 9.73 s on first use and under a second
on subsequent runs. The updater expects a single file, so keep that experiment
out of the release.

To repeat the packaging job, run these commands from a clean checkout with
uv 0.13.12 in a disposable shell. They isolate the runtime and build environment
from other Python installations. Use a fresh distribution directory.

```sh
set -eu
area="$(mktemp -d)"
export UV_PYTHON_INSTALL_DIR="$area/python" UV_PYTHON_BIN_DIR="$area/bin"
export UV_MANAGED_PYTHON=1 UV_PYTHON=3.13.18 UV_PROJECT_ENVIRONMENT="$area/env"
export ATELIER_NO_UPDATE_CHECK=1
uv python install "$UV_PYTHON"
uv sync --locked --no-dev --group build
uv run --no-sync python scripts/build_binary.py --work "$area/work" --output "$area/out"
for trial in 1 2 3
do
  uv run --no-sync python scripts/release_smoke.py "$area/out/atelier"
done
```

Record the three first-output times and compare their median with the last
published version on the same machine. Investigate a repeatable slowdown
before tagging. Review this pin on every release, including Python and native
library fixes. The measured profiles used OpenSSL 3.5.10 in both builds and
SQLite 3.54.1 in the pinned build versus 3.55.0 in the later one. Review
upstream fixes before distribution. When testing another distribution, update
the pin and built-in extension check together and repeat the startup and
functional tests. Do not keep an older runtime at the expense of necessary
security fixes. Recheck the final signed binary.

## Distribution signing after approval

No provider credentials are used in branch builds. The tag workflow currently
rebuilds binaries. **Do not tag for signed distribution** until the signing
and verification steps below are integrated into protected release jobs or
the publication jobs consume those exact verified artifacts. A local signature
will not transfer to a rebuild. Never put identities, certificates, tokens or
private keys in Git, logs or a job that executes pull request code.

### macOS

On an approved Mac use a Developer ID Application identity available to
the keychain and a separately provisioned notarytool keychain profile.
Set `MAC_SIGNING_IDENTITY` to the full approved identity. Rebuild the archive
so PyInstaller signs embedded libraries under the same identity. Sign only
once the owner has approved attribution. The next commands include a
submission to Apple. They are **not** part of a local test.

```sh
uv run --locked python scripts/build_binary.py \
  --output dist/distribution --work build/distribution \
  --mac-signing-identity "${MAC_SIGNING_IDENTITY:?select the approved identity}"
binary=dist/distribution/atelier
codesign --verify --strict --deep --verbose=2 "$binary"
ditto -c -k --keepParent "$binary" dist/distribution/notarize.zip
xcrun notarytool submit dist/distribution/notarize.zip \
  --keychain-profile "${NOTARY_PROFILE:?select the approved profile}" --wait
```

Require the submission to be **Accepted**. Retain the submission ID and review
the log on any other result. Run `spctl --assess --type execute --verbose=4 "$binary"`
and the artifact checks on a clean Mac with an ordinary download. A raw
executable or ZIP cannot carry a stapled ticket. Test online verification and
use a supported signed package and stapled ticket if offline verification is
required. See [Apple’s notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)
and [PyInstaller’s macOS signing notes](https://www.pyinstaller.org/en/stable/feature-notes.html#macos-binary-code-signing).

### Windows

On an approved Windows signing host use the Windows SDK and an authorized
code signing certificate with its approved RFC 3161 timestamp service.
Use the thumbprint to select the exact certificate and record the signer.
Run in PowerShell.

```powershell
if (-not $env:WINDOWS_CERT_THUMBPRINT -or -not $env:TIMESTAMP_URL) { throw "Signing configuration missing" }
signtool sign /sha1 $env:WINDOWS_CERT_THUMBPRINT /fd SHA256 /tr $env:TIMESTAMP_URL /td SHA256 dist\atelier.exe
if ($LASTEXITCODE -ne 0) { throw "Signing failed" }
signtool verify /pa /v /tw dist\atelier.exe
if ($LASTEXITCODE -ne 0) { throw "Signature or timestamp verification failed" }
$verified = Get-AuthenticodeSignature dist\atelier.exe
if ($verified.Status -ne 'Valid' -or $verified.SignerCertificate.Thumbprint -ne $env:WINDOWS_CERT_THUMBPRINT) { throw "Unexpected signer" }
uv run --locked python scripts/release_smoke.py dist\atelier.exe
```

See [Microsoft SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool).
Test normal download, first launch, upgrade and removal on a fresh Windows
profile with Git Bash. Record any SmartScreen prompt.

## Publication record

Rename each final artifact to the name the installer expects. Generate
SHA256SUMS **after** signing. Verify hashes against the exact downloads,
including the wheel and source archive. Record signing status by platform,
tag and commit, UI bundle hashes, docs revision, helper pin, test logs and
rollback versions. Verify the current and rate-limited update paths and
one real sample on a disposable account before broader promotion.

// Builds Ghosthand.app (one universal binary) for the npm package and the Mac installer.
// Run with `pnpm build` (Node strips the types). Every Ghosthand.app comes from here: the CLI
// never assembles or signs a bundle on the user's Mac, it only copies this one to ~/Applications.
//
//   website/openapi.yaml ──Hey API──> src/generated/daemon (typed SDK) ──tsc──> dist/bin.js (npm bin,
//                     the CLI on every OS: local daemon on macOS, ghosthand.dev elsewhere)
//   website/wrangler.jsonc CLOUD_PHONE_SALES ──> src/generated/cloud-sales.ts (does the help name cloud iPhones)
//   src help text ──scripts/generate-manual.ts──> daemon/Sources/ghosthand/cli-manual.swift (MCP manual)
//   --js: only these steps, on any OS (no daemon/ needed)
//
//   swift build --arch arm64 --arch x86_64 ──> Contents/MacOS/ghosthand ──> dist/Ghosthand.app (run by dist/bin.js)
//   swift-stdlib-tool ──> Contents/Frameworks/libswift*.dylib (macOS < 26)    │ codesign: Developer ID +
//                                                                             │ hardened runtime, else ad-hoc
//                                                                             ▼
//                          --release: notarize + staple ──> release/Ghosthand-<v>.zip    (app updates)
//                                                      └──> release/Ghosthand-<v>.pkg    (download page)
//                          --upload: release/* ──wrangler r2──> ghosthand-releases, latest.json last
//
// --dev: a debug build for this Mac only, at daemon/.build/Ghosthand.app (no pkg). Use it with
// `GHOSTHAND_APP=../daemon/.build/Ghosthand.app node dist/bin.js <command>`; the first command
// copies it to ~/Applications and moves the daemon to it.
//
// Signing uses the Developer ID certificates from the environment (Sigillo project macos-release:
// `sigillo run -- node scripts/build.ts`). Without them the app is ad-hoc signed and the .pkg
// unsigned, and --release fails.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import dedent from 'string-dedent'
import { createClient } from '@hey-api/openapi-ts'

const npmDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(npmDir, '..')
const dev = process.argv.includes('--dev')

// ── 0. npm bin (JavaScript) ─────────────────────────────────────────

/** The website's switch for cloud iPhones, so the CLI has no copy of it to keep in sync. */
function readCloudSales(): string {
  const config = fs.readFileSync(path.join(repoRoot, 'website', 'wrangler.jsonc'), 'utf8')
  const values = new Set([...config.matchAll(/^\s*"CLOUD_PHONE_SALES":\s*"(closed|invite|open)"/gm)].map((match) => match[1]!))
  if (values.size !== 1) throw new Error(`website/wrangler.jsonc: CLOUD_PHONE_SALES must have one value in every environment, found: ${[...values].join(', ') || 'none'}`)
  return [...values][0]!
}

{
  // The generated client is rebuilt from the committed spec every time, so it never drifts from it.
  await createClient({
    input: path.join(repoRoot, 'website', 'openapi.yaml'),
    output: { path: path.join(npmDir, 'src', 'generated', 'daemon'), entryFile: false, importFileExtension: '.ts', clean: true },
    plugins: ['@hey-api/client-fetch', '@hey-api/typescript', '@hey-api/sdk'],
    logs: { level: 'silent' },
  })
  fs.writeFileSync(path.join(npmDir, 'src', 'generated', 'cloud-sales.ts'), dedent`
    // Written by scripts/build.ts from website/wrangler.jsonc.
    export const CLOUD_PHONE_SALES = '${readCloudSales()}' as 'closed' | 'invite' | 'open'

  `)
  execFileSync('pnpm', ['exec', 'tsc', '-p', npmDir], { cwd: npmDir, stdio: 'inherit' })
  fs.chmodSync(path.join(npmDir, 'dist', 'bin.js'), 0o755)
  console.log('compiled dist/bin.js')
  // Before swift build: the daemon compiles the CLI help as its MCP manual.
  execFileSync('node', [path.join(npmDir, 'scripts', 'generate-manual.ts')], { cwd: npmDir, stdio: 'inherit' })
  if (process.argv.includes('--js')) process.exit(0)
}
// The Swift package is the private submodule ghosthand-dev/ghosthand-daemon. Package.swift passes
// linker paths relative to its root, so swift runs there.
const daemonRoot = path.join(repoRoot, 'daemon')
if (!fs.existsSync(path.join(daemonRoot, 'Package.swift'))) {
  throw new Error('daemon/ is empty. Building ghosthand needs read access to ghosthand-dev/ghosthand-daemon: git submodule update --init && git -C daemon switch main')
}
const app = dev ? path.join(daemonRoot, '.build', 'Ghosthand.app') : path.join(npmDir, 'dist', 'Ghosthand.app')
const binary = path.join(app, 'Contents', 'MacOS', 'ghosthand')
const releaseDir = path.join(npmDir, 'release')
const archs = dev ? [os.arch() === 'arm64' ? 'arm64' : 'x86_64'] : ['arm64', 'x86_64']
const configuration = dev ? 'debug' : 'release'
const bundleId = 'com.remorses.ghosthand'
const pkgId = 'com.remorses.ghosthand.pkg'
const releaseBucket = 'ghosthand-releases'
const minMacOS = '14.0'

const release = process.argv.includes('--release')
if (dev && release) throw new Error('--dev and --release exclude each other')
const upload = process.argv.includes('--upload')

function run(cmd: string, args: string[], options: { cwd?: string } = {}): string {
  return execFileSync(cmd, args, { cwd: options.cwd ?? daemonRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
}

function log(message: string) {
  console.log(message)
}

if (process.platform !== 'darwin') {
  throw new Error('ghosthand builds only on macOS')
}
const pkg = JSON.parse(fs.readFileSync(path.join(npmDir, 'package.json'), 'utf8')) as { version: string }
const version = pkg.version
// Changes on every build: the CLI and the app compare it to find a stale daemon or window.
const buildNumber = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghosthand-build-'))

// ── 1. universal binary ─────────────────────────────────────────────

// Swift Build links every --arch into one universal binary. Dev: no --arch, so it shares the
// build cache with a plain `swift build` (else each switch relinks).
const buildArgs = ['build', '-c', configuration, ...(dev ? [] : archs.flatMap((arch) => ['--arch', arch]))]
log(`building ${archs.join(' + ')} (swift ${buildArgs.join(' ')})`)
execFileSync('swift', buildArgs, { cwd: daemonRoot, stdio: 'inherit' })
const binPath = run('swift', [...buildArgs, '--show-bin-path'])

fs.rmSync(app, { recursive: true, force: true })
fs.mkdirSync(path.dirname(binary), { recursive: true })
fs.copyFileSync(path.join(binPath, 'ghosthand'), binary)
// Local symbols are about half the size (68 MB -> 34 MB); the __info_plist and __openapi sections stay.
if (!dev) {
  log('stripping local symbols')
  run('strip', ['-x', binary])
}
fs.chmodSync(binary, 0o755)

const found = run('lipo', ['-archs', binary]).split(/\s+/).sort()
if (found.join(' ') !== [...archs].sort().join(' ')) {
  throw new Error(`universal binary has archs "${found.join(' ')}", expected "${archs.join(' ')}"`)
}
log(`archs: ${found.join(' ')}`)

// The CLI prints its own version (ghosthandVersion in daemon.swift); npm must publish the same one.
const binVersion = run(binary, ['--version'])
if (binVersion !== version) {
  throw new Error(`binary version ${binVersion} differs from package.json version ${version}. Update ghosthandVersion in daemon/Sources/ghosthand/daemon.swift`)
}

// ── 2. bundle ───────────────────────────────────────────────────────

// Same keys as GhosthandApplication.install gives a dev build, plus the release markers.
const infoPath = path.join(app, 'Contents', 'Info.plist')
const info = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', path.join(daemonRoot, 'Sources/ghosthand/Info.plist')])) as Record<string, unknown>
Object.assign(info, {
  CFBundleExecutable: 'ghosthand',
  CFBundleName: 'Ghosthand',
  // Activity Monitor shows the display name. Finder and Spotlight keep the file name, Ghosthand.app.
  CFBundleDisplayName: 'ghosthand-daemon',
  CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: version,
  CFBundleVersion: buildNumber,
  LSMinimumSystemVersion: minMacOS,
  // No Dock icon for the daemon; the windows switch to a regular app at runtime.
  LSUIElement: true,
  GhosthandRelease: true,
  GhosthandSourceBuildID: `${version}+${buildNumber}`,
  // Not a notarized release (--dev or a plain local build): the daemon's updater never replaces it by itself.
  ...(release ? {} : { GhosthandLocalBuild: true }),
})
const infoJson = path.join(tmp, 'Info.json')
fs.writeFileSync(infoJson, JSON.stringify(info))
run('plutil', ['-convert', 'xml1', '-o', infoPath, infoJson])
fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true })
fs.copyFileSync(path.join(daemonRoot, 'Assets/ghosthand-icon.icns'), path.join(app, 'Contents', 'Resources', 'ghosthand.icns'))

// Swift 6.2+ links back-deploy libraries like @rpath/libswiftCompatibilitySpan.dylib (Span types,
// used by swift-nio) when the target is below macOS 26. macOS 26+ has them in /usr/lib/swift; older
// macOS loads our copy in Contents/Frameworks. swift-stdlib-tool is what Xcode runs to embed them.
// https://github.com/apple/swift-collections/issues/732
const frameworks = path.join(app, 'Contents', 'Frameworks')
run('xcrun', ['swift-stdlib-tool', '--copy', '--scan-executable', binary, '--platform', 'macosx', '--destination', frameworks])
// Only /usr/lib/swift, then Frameworks. The build Mac's toolchain paths would load its copy instead
// on a Mac with Xcode, hiding a missing library.
const rpaths = [...run('otool', ['-l', binary]).matchAll(/cmd LC_RPATH\n.*\n\s*path (.+) \(offset/g)].map((m) => m[1])
const dropped = [...new Set(rpaths)].filter((rpath) => rpath !== '/usr/lib/swift')
run('install_name_tool', [...dropped.flatMap((rpath) => ['-delete_rpath', rpath]), '-add_rpath', '@executable_path/../Frameworks', binary])
const rpathLibs = [...new Set([...run('otool', ['-L', binary]).matchAll(/@rpath\/(\S+)/g)].map((m) => m[1]))]
const missing = rpathLibs.filter((lib) => !fs.existsSync(path.join(frameworks, lib)))
if (missing.length) throw new Error(`not in Contents/Frameworks: ${missing.join(', ')}`)
const embeddedLibs = fs.existsSync(frameworks) ? fs.readdirSync(frameworks).map((lib) => path.join(frameworks, lib)) : []
log(`embedded ${embeddedLibs.map((lib) => path.basename(lib)).join(', ') || 'no Swift back-deploy libraries'}`)
log(`bundle ${app} (version ${version}, build ${buildNumber})`)

// ── 3. sign ─────────────────────────────────────────────────────────

/** The Developer ID certificates from the environment (Sigillo macos-release), imported into a
 *  temporary keychain that is deleted on exit. The login keychain is never touched, so signing
 *  works the same on any Mac and never shows a keychain access dialog. */
function signingKeychain(): string | undefined {
  const {
    DEVELOPER_ID_APPLICATION_P12_BASE64: appP12,
    DEVELOPER_ID_INSTALLER_P12_BASE64: installerP12,
    DEVELOPER_ID_P12_PASSWORD: password,
  } = process.env
  if (!appP12 || !installerP12 || !password) return undefined
  const keychain = path.join(tmp, 'signing.keychain-db')
  // codesign and productbuild only find identities in the search list.
  const searchList = run('security', ['list-keychains', '-d', 'user']).split('\n').map((line) => line.trim().replace(/^"|"$/g, '')).filter(Boolean)
  process.on('exit', () => {
    execFileSync('security', ['list-keychains', '-d', 'user', '-s', ...searchList])
    // Gone already when the build finished and removed its temporary folder.
    if (fs.existsSync(keychain)) execFileSync('security', ['delete-keychain', keychain], { stdio: 'ignore' })
  })
  run('security', ['create-keychain', '-p', password, keychain])
  // No auto-lock: notarization takes minutes and productbuild signs after it.
  run('security', ['set-keychain-settings', keychain])
  run('security', ['unlock-keychain', '-p', password, keychain])
  for (const [name, base64, tool] of [['application', appP12, '/usr/bin/codesign'], ['installer', installerP12, '/usr/bin/productbuild']]) {
    const file = path.join(tmp, `${name}.p12`)
    fs.writeFileSync(file, Buffer.from(base64, 'base64'), { mode: 0o600 })
    run('security', ['import', file, '-k', keychain, '-P', password, '-T', tool])
    fs.rmSync(file)
  }
  run('security', ['set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain])
  run('security', ['list-keychains', '-d', 'user', '-s', keychain, ...searchList])
  log('imported the Developer ID certificates into a temporary keychain')
  return keychain
}

/** First valid identity whose name starts with `prefix`, e.g. "Developer ID Application". */
function identity({ prefix, policy, keychain }: { prefix: string; policy?: string; keychain?: string }): string | undefined {
  const out = run('security', ['find-identity', '-v', ...(policy ? ['-p', policy] : []), ...(keychain ? [keychain] : [])])
  return out.split('\n').map((line) => line.match(/"(.+)"/)?.[1]).find((name) => name?.startsWith(prefix))
}

const keychain = signingKeychain()
const appIdentity = identity({ prefix: 'Developer ID Application', policy: 'codesigning', keychain })
const installerIdentity = identity({ prefix: 'Developer ID Installer', keychain })
if (release && (!appIdentity || !installerIdentity)) {
  throw new Error('--release needs the Developer ID certificates: DEVELOPER_ID_*_P12_BASE64 and DEVELOPER_ID_P12_PASSWORD (Sigillo macos-release)')
}

if (appIdentity) {
  // Hardened runtime blocks camera and audio capture without these (screen and sound of the iPhone).
  const entitlements = path.join(tmp, 'ghosthand.entitlements')
  fs.writeFileSync(entitlements, dedent`
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0">
    <dict>
      <key>com.apple.security.device.camera</key>
      <true/>
      <key>com.apple.security.device.audio-input</key>
      <true/>
    </dict>
    </plist>
  `)
  log(`signing with ${appIdentity} (hardened runtime)`)
  const sign = ['--force', '--timestamp', '--options', 'runtime', ...(keychain ? ['--keychain', keychain] : []), '--sign', appIdentity]
  // Nested code first: the app signature seals the signed libraries in Frameworks.
  for (const lib of embeddedLibs) run('codesign', [...sign, lib])
  run('codesign', [...sign, '--entitlements', entitlements, app])
} else {
  // Same designated requirement as a dev install, so macOS permissions survive rebuilds.
  log('no Developer ID Application identity: ad-hoc signing')
  for (const lib of embeddedLibs) run('codesign', ['--force', '--sign', '-', lib])
  run('codesign', ['--force', '--sign', '-', '--identifier', bundleId, '--requirements', `=designated => identifier "${bundleId}"`, app])
}
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
log('signature verified')

if (dev) {
  fs.rmSync(tmp, { recursive: true, force: true })
  log(`ghosthand ${version} dev build ready: ${binary}`)
  process.exit(0)
}

// ── 4. notarize, zip and pkg ────────────────────────────────────────

/** Submits a zip or pkg to Apple and waits; throws with Apple's log when it is not accepted. */
function notarize(file: string) {
  const { APP_STORE_CONNECT_KEY_ID: keyId, APP_STORE_CONNECT_ISSUER_ID: issuer, APP_STORE_CONNECT_KEY_P8: p8 } = process.env
  if (!keyId || !issuer || !p8) throw new Error('notarizing needs APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID and APP_STORE_CONNECT_KEY_P8')
  const keyFile = path.join(tmp, `AuthKey_${keyId}.p8`)
  fs.writeFileSync(keyFile, p8, { mode: 0o600 })
  const auth = ['--key', keyFile, '--key-id', keyId, '--issuer', issuer]
  try {
    log(`notarizing ${path.basename(file)} (takes a few minutes)`)
    const result = JSON.parse(run('xcrun', ['notarytool', 'submit', file, ...auth, '--wait', '--output-format', 'json'])) as { id: string; status: string }
    if (result.status !== 'Accepted') {
      const details = run('xcrun', ['notarytool', 'log', result.id, ...auth])
      throw new Error(`notarization of ${path.basename(file)} ended with ${result.status}:\n${details}`)
    }
    log(`notarized ${path.basename(file)} (${result.id})`)
  } finally {
    fs.rmSync(keyFile, { force: true })
  }
}

fs.rmSync(releaseDir, { recursive: true, force: true })
fs.mkdirSync(releaseDir, { recursive: true })
const zipName = `Ghosthand-${version}.zip`
const pkgName = `Ghosthand-${version}.pkg`

if (release) {
  const submission = path.join(tmp, 'Ghosthand-notarize.zip')
  run('ditto', ['-c', '-k', '--keepParent', app, submission])
  notarize(submission)
  run('xcrun', ['stapler', 'staple', app])
}
// The stapled app: the daemon's updater downloads this.
run('ditto', ['-c', '-k', '--keepParent', app, path.join(releaseDir, zipName)])
log(`wrote release/${zipName}`)

// The installer: current user only (~/Applications, no admin password), then opens the app.
const pkgRoot = path.join(tmp, 'pkg-root')
const scripts = path.join(tmp, 'pkg-scripts')
fs.mkdirSync(pkgRoot)
fs.mkdirSync(scripts)
run('ditto', [app, path.join(pkgRoot, 'Ghosthand.app')])
const componentPlist = path.join(tmp, 'component.plist')
run('pkgbuild', ['--analyze', '--root', pkgRoot, componentPlist])
// Relocatable bundles are installed over any copy with the same bundle id (an npm cache, a dev
// build) instead of ~/Applications.
run('plutil', ['-replace', '0.BundleIsRelocatable', '-bool', 'NO', componentPlist])
const postinstall = path.join(scripts, 'postinstall')
fs.writeFileSync(postinstall, dedent`
  #!/bin/bash
  # Opens the app as the logged-in user: its first window is setup until this Mac has a ready iPhone.
  # -n: a new instance runs the new build. Plain open would only activate an old window still
  # running, and the old daemon would stay (the new instance moves it to this build).
  APP="$2/Applications/Ghosthand.app"
  [ -d "$APP" ] || APP="$HOME/Applications/Ghosthand.app"
  if [ "$(id -u)" = 0 ]; then
    USER_NAME="$(stat -f %Su /dev/console)"
    launchctl asuser "$(id -u "$USER_NAME")" sudo -u "$USER_NAME" open -n "$APP" || true
  else
    open -n "$APP" || true
  fi
  exit 0
`)
fs.chmodSync(postinstall, 0o755)
const componentPkg = path.join(tmp, 'Ghosthand-component.pkg')
run('pkgbuild', [
  '--root', pkgRoot, '--component-plist', componentPlist, '--install-location', '/Applications',
  '--scripts', scripts, '--identifier', pkgId, '--version', version, componentPkg,
])
const distribution = path.join(tmp, 'distribution.xml')
fs.writeFileSync(distribution, dedent`
  <?xml version="1.0" encoding="utf-8"?>
  <installer-gui-script minSpecVersion="2">
    <title>Ghosthand</title>
    <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
    <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
    <volume-check>
      <allowed-os-versions><os-version min="${minMacOS}"/></allowed-os-versions>
    </volume-check>
    <choices-outline>
      <line choice="default"><line choice="${pkgId}"/></line>
    </choices-outline>
    <choice id="default"/>
    <choice id="${pkgId}" visible="false"><pkg-ref id="${pkgId}"/></choice>
    <pkg-ref id="${pkgId}" version="${version}" onConclusion="none">${path.basename(componentPkg)}</pkg-ref>
  </installer-gui-script>
`)
const pkgPath = path.join(releaseDir, pkgName)
run('productbuild', [
  '--distribution', distribution, '--package-path', tmp,
  ...(installerIdentity ? ['--sign', installerIdentity, ...(keychain ? ['--keychain', keychain] : [])] : []), pkgPath,
])
if (release) {
  notarize(pkgPath)
  run('xcrun', ['stapler', 'staple', pkgPath])
}
log(`wrote release/${pkgName}${installerIdentity ? ` (signed by ${installerIdentity})` : ' (unsigned)'}`)

// `build`: the daemon's updater installs the zip when it is newer than the installed app.
const latest = { version, build: `${version}+${buildNumber}`, pkg: pkgName, zip: zipName, publishedAt: new Date().toISOString() }
fs.writeFileSync(path.join(releaseDir, 'latest.json'), JSON.stringify(latest, null, 2) + '\n')
fs.rmSync(tmp, { recursive: true, force: true })
log(`ghosthand ${version} ready: ${app}`)

// ── 5. upload ───────────────────────────────────────────────────────

if (upload) {
  if (!release) throw new Error('--upload needs --release: never upload an unsigned build')
  // latest.json last: the download page and updaters must never see a version whose files are missing.
  for (const file of [pkgName, zipName, 'latest.json']) {
    log(`uploading ${file} to r2 ${releaseBucket}`)
    execFileSync('pnpm', ['exec', 'wrangler', 'r2', 'object', 'put', `${releaseBucket}/${file}`, '--file', path.join(releaseDir, file), '--remote'], {
      cwd: path.join(repoRoot, 'website'),
      stdio: 'inherit',
    })
  }
  log('uploaded')
}

/** Package an internal Apple Silicon pilot from an already verified ad-hoc Angel app. */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, statSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { writeMacOSAppUpdateConfig, verifyMacOSAppUpdateConfig } from './macos-app-update-config.mjs'
import { installPilotKeychain } from './angel-keychain-pilot.mjs'
import { verifyAngelPilotAccount, pilotNumber, pilotOrigin, pilotPath } from './angel-pilot.mjs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { withPilotSigningKeychain } from './macos-signing-keychain.mjs'

const fingerprint = '8F887096C1726D1718AECA24D72E606851C98D7E'
const certificate = '40a201d836b7d70992ce69d534fb2cdf9d9525b21de1e98be56d2067724d8a51'
const id = 'ru.angelagency.angel'
const [source, target, build] = process.argv.slice(2)
if (process.platform !== 'darwin' || !source || !target || !/^[1-9][0-9]{0,3}$/u.test(build ?? '')) {
  throw new Error('Usage: node sign-angel-pilot.mjs <ad-hoc.app> <new-output-directory> <1-9999>')
}
const run = (program, args) => execFileSync(program, args, { encoding: 'utf8', stdio: 'pipe' }).trim()
const sign = (...args) => run('/usr/bin/codesign', args)
const verify = path => sign('--verify', '--deep', '--strict', path)
const plist = (bundle, command) => run('/usr/libexec/PlistBuddy', ['-c', command, join(bundle, 'Contents/Info.plist')])
const sourceApp = resolve(source)
if (plist(sourceApp, 'Print CFBundleIdentifier') !== id) throw new Error('Expected Angel Harness')
verify(sourceApp)
const details = spawnSync('/usr/bin/codesign', ['-dv', sourceApp], { encoding: 'utf8' })
if (details.status !== 0 || !/^Signature=adhoc$/mu.test(details.stderr)) throw new Error('Expected ad-hoc input')
const require = createRequire(import.meta.url)
const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'))
const { extractFile } = builderRequire('@electron/asar')
const manifest = JSON.parse(extractFile(join(sourceApp, 'Contents/Resources/app.asar'), 'package.json').toString())
const version = manifest.version
if (manifest.dshAngelKeychainXpc !== true || pilotNumber(version) !== build || manifest.dshAngelUpdateOrigin !== pilotOrigin ||
    manifest.dshDesktopUpdateChannel !== 'stable' || manifest.dshDesktopAppId !== id ||
    manifest.dshAngelManagedAccountTarget !== 'mac-arm64' ||
    plist(sourceApp, 'Print CFBundleShortVersionString') !== version) {
  throw new Error('Expected a matching mac-arm64 pilot input built with --build-version <version>-test.pilot.<build>')
}
verifyAngelPilotAccount(version, path => JSON.parse(extractFile(join(sourceApp, 'Contents/Resources/app.asar'), path).toString()))
const output = resolve(target)
mkdirSync(output, { mode: 0o700 })
const stage = join(output, 'stage')
mkdirSync(stage)
const app = join(stage, 'Angel Harness.app')
const dmg = join(output, `angel-pilot-${build}.dmg`)
run('/usr/bin/ditto', [sourceApp, app])
plist(app, 'Set CFBundleVersion ' + build)
const feed = { publicUrl: pilotOrigin + pilotPath, channel: 'stable' }
const cache = 'angel-pilot-mac-arm64'
await writeMacOSAppUpdateConfig(join(app, 'Contents/Resources'), feed, cache)
await verifyMacOSAppUpdateConfig(app, feed, cache)
const temporary = mkdtempSync(join(tmpdir(), 'angel-pilot-'))
const file = join(temporary, 'identity.p12')
const requirement = 'certificate leaf = H"' + fingerprint + '"'
try {
  const { password, p12 } = JSON.parse(run('pass', ['show', 'angelagency/macos/pilot-signing']))
  writeFileSync(file, Buffer.from(p12, 'base64'), { mode: 0o600, flag: 'wx' })
  await withPilotSigningKeychain({ CSC_LINK: file, CSC_KEY_PASSWORD: password }, fingerprint, async env => {
    const args = ['--force', '--sign', fingerprint, '--keychain', env.CSC_KEYCHAIN, '--timestamp=none']
    const prefix = join(temporary, 'cert')
    sign('-d', '--extract-certificates=' + prefix, env.DSH_DESKTOP_MACOS_SIGNING_PROBE)
    if ((await digest(prefix + '0')) !== certificate) throw new Error('Unexpected pilot certificate')
    // Sign nested code before its enclosing bundle. Do not carry forward ad-hoc requirements.
    function visit(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) visit(path)
        else if (entry.isFile() && (/\.(node|dylib|so)$/u.test(entry.name) || (statSync(path).mode & 0o111) !== 0)) {
          if (run('/usr/bin/file', ['-b', path]).includes('Mach-O')) sign(...args, '--preserve-metadata=identifier,flags,entitlements', path)
        }
      }
      if (dir === app) installPilotKeychain(app, (...params) => sign(...args, ...params), requirement)
      if (/\.(app|framework|xpc)$/u.test(dir)) sign(...args, '--preserve-metadata=identifier,flags,entitlements', dir)
    }
    visit(app)
    verify(app)
    sign('--verify', '-R=identifier "' + id + '" and ' + requirement, app)
    run('/usr/bin/hdiutil', ['create', '-volname', 'Angel Harness Pilot', '-format', 'UDZO', '-srcfolder', stage, dmg])
    sign(...args, dmg)
    sign('--verify', '-R=' + requirement, dmg)
  })
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
run('/usr/bin/hdiutil', ['verify', dmg])
console.log(await digest(dmg), dmg)

const archive = join(output, `angel-${version}-mac-arm64.zip`)
run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, archive])
const sha256 = await digest(archive)
const fileName = `angel-${version}-mac-arm64-${sha256.slice(0, 16)}.zip`
const metadata = {
  version, fileName, size: statSync(archive).size, sha256, sha512: await digest(archive, 'sha512', 'base64'),
  releaseDate: new Date().toISOString(),
}
writeFileSync(join(output, 'pilot.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' })
console.log(sha256, archive)

async function digest(path, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest(encoding)
}

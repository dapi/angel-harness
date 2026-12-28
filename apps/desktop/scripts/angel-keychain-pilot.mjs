/** The signed XPC bundle is immutable across desktop builds. Never re-sign a cached copy. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../native/angel-keychain/', import.meta.url))
const service = 'ru.angelagency.angel.keychain'
const bundle = service + '.xpc'
// Changing this pin is a deliberate new Keychain migration, never an incidental rebuild.
const expectedHelper = 'c0458e0698f602237d189c5972f531ddc4fe90042780f53acc70d56efa5c8934'
const compile = (...args) => execFileSync('/usr/bin/xcrun', ['clang', '-target', 'arm64-apple-macos12',
  '-fobjc-arc', '-fblocks', '-O2', '-Werror', '-framework', 'Foundation', ...args], { cwd: source, stdio: 'inherit' })

/** Install after signing other nested code, before sealing the outer bundle. */
export function installPilotKeychain(app, sign, requirement) {
  const hash = createHash('sha256')
  for (const name of ['Service.m', 'Identity.h', 'Info.plist']) hash.update(readFileSync(join(source, name)))
  const cache = join(homedir(), 'Library/Application Support/Angel Pilot Signing/Keychain', hash.digest('hex'))
  const cached = join(cache, bundle)
  const check = path => {
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--deep',
      '-R=identifier "' + service + '" and ' + requirement, path])
    const binary = join(path, 'Contents/MacOS/Angel Keychain')
    const digest = createHash('sha256').update(readFileSync(binary)).digest('hex')
    if (digest !== expectedHelper) throw new Error('Angel Keychain binary changed. Restore the verified pilot helper before signing.')
  }
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  if (!existsSync(cached)) {
    const work = mkdtempSync(join(cache, 'build-'))
    try {
      const staged = join(work, bundle)
      const contents = join(staged, 'Contents')
      mkdirSync(join(contents, 'MacOS'), { recursive: true })
      copyFileSync(join(source, 'Info.plist'), join(contents, 'Info.plist'))
      compile('-framework', 'AppKit', '-framework', 'Security', 'Service.m', '-o', join(contents, 'MacOS', 'Angel Keychain'))
      sign('--options', 'runtime', staged)
      check(staged)
      renameSync(staged, cached)
    } finally { rmSync(work, { force: true, recursive: true }) }
  }
  check(cached)
  const destination = join(app, 'Contents/XPCServices', bundle)
  mkdirSync(dirname(destination), { recursive: true })
  cpSync(cached, destination, { recursive: true, force: false, errorOnExist: true })
  check(destination)
  console.log('Angel Keychain SHA-256', expectedHelper)
  const bridge = join(app, 'Contents/Resources/angel-keychain.node')
  compile('-bundle', '-undefined', 'dynamic_lookup', '-I' + resolve(dirname(process.execPath), '../include/node'),
    'Bridge.m', '-o', bridge)
  sign('--identifier', service + '.bridge', bridge)
}

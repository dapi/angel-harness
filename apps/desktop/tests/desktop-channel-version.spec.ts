import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { verifyAngelPilotAccount } from '../scripts/angel-pilot.mjs'
import { desktopCiVersion } from '../scripts/desktop-ci-version.mjs'
import { desktopBuildVersionPrefix } from '../scripts/desktop-build-version.mjs'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { resolveDesktopAutoUpdateConfig, resolveDesktopUploadConfig } from '../../desktop-publisher/src/desktop-auto-update-environment.mjs'

it('keeps the Angel test feed stable and out of the DeepSeek COS publisher', () => {
  const env = { ANGEL_DESKTOP_UPDATE_ORIGIN: 'https://updates.example.test', DSH_DESKTOP_UPDATE_CHANNEL: 'nightly' }
  expect(resolveDesktopAutoUpdateConfig(env, 'darwin', 'arm64')).toMatchObject({
    channel: 'stable', publicUrl: 'https://updates.example.test/desktop/feeds/mac-arm64/',
  })
  expect(resolveDesktopAutoUpdateConfig(env, 'win32', 'x64')).toMatchObject({
    channel: 'stable', publicUrl: 'https://updates.example.test/desktop/feeds/win-x64/',
  })
  expect(() => resolveDesktopUploadConfig(env, 'darwin', 'arm64')).toThrow('Angel release pipeline')
  expect(() => resolveDesktopAutoUpdateConfig({ ANGEL_DESKTOP_UPDATE_ORIGIN: 'http://example.test' }, 'darwin', 'arm64')).toThrow('HTTPS')
})

it.each(['nightly', 'stable'] as const)('resolves every CI version mode independently of %s', (channel) => {
  const now = new Date('2026-11-03T00:00:00Z')
  for (const version of ['1.2.3', '1.2.3-alpha.1', '1.2.3-rc.1']) {
    const env = { DSH_DESKTOP_UPDATE_CHANNEL: channel, GITHUB_RUN_NUMBER: '7', GITHUB_RUN_ATTEMPT: '2' }
    const generated = `${desktopBuildVersionPrefix(version)}20261103.7.2`
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'follow-dsh' }, version, now)).toBe(version)
    for (const preset of ['test', 'production']) {
      expect(desktopCiVersion({ ...env, DSH_PACKAGING_PRESET: preset, PACKAGE_VERSION_MODE: 'build-number' }, version, now)).toBe(generated)
    }
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'product' }, version, now)).toBe(version)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'auto' }, version, now)).toBe(generated)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: generated }, version, now)).toBe(generated)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'production' }, version, now)).toBe(version)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'test' }, version, now)).toBe(generated)
    expect(() => desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: 'invalid' }, version, now)).toThrow('Invalid build version')
  }
})

it.each(['arm64', 'x64'] as const)('embeds stable in a prerelease macOS %s package and provider', (arch) => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: 'stable',
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
    DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
    APPLE_KEYCHAIN_PROFILE: 'channel-test',
  }, 'darwin', arch)
  expect(config.extraMetadata).toMatchObject({ version, dshDesktopUpdateChannel: 'stable', dshAngelLocalVoice: true })
  if (arch === 'arm64') expect(config.extraMetadata).toMatchObject({ dshAngelReturnQualifiedTarget: 'mac-arm64', dshAngelManagedAccountTarget: 'mac-arm64' })
  else {
    expect(config.extraMetadata).not.toHaveProperty('dshAngelReturnQualifiedTarget')
    expect(config.extraMetadata).not.toHaveProperty('dshAngelManagedAccountTarget')
  }
  expect(config.publish).toEqual([{ provider: 'generic', url: `https://download.deepseek.com/dsh-desk/feeds/mac-${arch}/`, channel: 'stable' }])
})

it('enables browser return only for the verified Apple Silicon target unless disabled', () => {
  const env = {
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_TARGET_PLATFORM: 'darwin',
    DSH_DESKTOP_TARGET_ARCH: 'arm64',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
    DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
    APPLE_KEYCHAIN_PROFILE: 'channel-test',
  }
  expect(createElectronBuilderConfig(env, 'darwin', 'x64').extraMetadata.dshAngelReturnQualifiedTarget).toBe('mac-arm64')
  expect(createElectronBuilderConfig({ ...env, DSH_DESKTOP_UNSIGNED: '1' }, 'darwin', 'x64').extraMetadata.dshAngelReturnQualifiedTarget).toBe('mac-arm64')
  const unsigned = createElectronBuilderConfig({ ...env, DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_ANGEL_RETURN_QUALIFIED: '0' }, 'darwin', 'x64')
  expect(unsigned.extraMetadata.dshAngelManagedAccountTarget).toBe('mac-arm64')
  expect(unsigned.asarUnpack).toContain('**/*.{node,dylib,dll,so,exe}')
  expect(createElectronBuilderConfig({ ...env, DSH_DESKTOP_ANGEL_RETURN_QUALIFIED: '0' }, 'darwin', 'x64').extraMetadata).not.toHaveProperty('dshAngelReturnQualifiedTarget')
  expect(createElectronBuilderConfig({ ...env, DSH_DESKTOP_TARGET_ARCH: 'x64', DSH_DESKTOP_ANGEL_RETURN_QUALIFIED: '1' }, 'darwin', 'arm64').extraMetadata).not.toHaveProperty('dshAngelReturnQualifiedTarget')
  expect(() => createElectronBuilderConfig({ ...env, DSH_DESKTOP_ANGEL_RETURN_QUALIFIED: 'true' }, 'darwin', 'x64')).toThrow('must be 0 or 1')
})

it('accepts a stable prerelease in an unsigned Windows x64 configuration', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: 'stable',
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_ANGEL_RETURN_QUALIFIED: '1',
  }, 'win32', 'x64')
  expect(config.extraMetadata).toMatchObject({ version, dshAngelLocalVoice: true })
  expect(config.extraMetadata).not.toHaveProperty('dshAngelReturnQualifiedTarget')
  expect(config.extraMetadata).not.toHaveProperty('dshAngelManagedAccountTarget')
  expect(config.extraMetadata.dshBuildTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  expect(config.publish).toBeNull()
})

it('pins the Angel feed and mandatory policy together and omits both from unsigned macOS builds', () => {
  const origin = 'https://updates.example.test'
  const env = {
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    ANGEL_DESKTOP_UPDATE_ORIGIN: origin,
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
    DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
    APPLE_KEYCHAIN_PROFILE: 'channel-test',
  }
  const config = createElectronBuilderConfig(env, 'darwin', 'arm64')
  expect(config.extraMetadata).toMatchObject({
    dshAngelUpdateOrigin: origin,
    dshMandatoryUpdatePolicy: { origin, authentication: 'anonymous', allowedPageOrigins: [origin] },
  })
  expect(config.publish).toEqual([{ provider: 'generic', url: origin + '/desktop/feeds/mac-arm64/', channel: 'stable' }])
  const local = createElectronBuilderConfig({ ...env, DSH_DESKTOP_UNSIGNED: '1' }, 'darwin', 'arm64')
  expect(local.publish).toBeNull()
  expect(local.extraMetadata).not.toHaveProperty('dshAngelUpdateOrigin')
  expect(local.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
})

it.each([
  ['arm64', 'test.pilot.603', true],
  ['arm64', 'test.20261227.603', false],
  ['arm64', 'test.pilot.0', false],
  ['arm64', 'test.pilot.603.extra', false],
  ['x64', 'test.pilot.603', false],
] as const)('isolates the macOS %s build %s from other update feeds', (arch, suffix, pilot) => {
  const product = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${product.version}-${suffix}`
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'ru.angelagency.angel',
    DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_BUILD_VERSION: version,
  }, 'darwin', arch)
  expect(config.extraMetadata).toMatchObject({ version, dshDesktopUpdateChannel: pilot ? 'stable' : 'nightly' })
  expect(config.extraMetadata.dshAngelKeychainXpc).toBe(pilot ? true : undefined)
  if (pilot) expect(config.extraMetadata).toHaveProperty('dshAngelUpdateOrigin', 'https://gateway.angelagency.ru')
  else expect(config.extraMetadata).not.toHaveProperty('dshAngelUpdateOrigin')
  expect(config.publish).toBeNull()
})

it('checks the account engine inside a packaged pilot before signing', () => {
  const version = '0.1.7'
  const account = { name: '@deepseek-ai/dsh-angel-account', version, engines: { dsh: '0.1.4' } }
  const read = (path: string) => {
    if (path === 'dsh/desktop-runtime.json') return { release: { version } }
    if (path === 'dsh/package.json') return { version }
    if (path === 'dsh/node_modules/@deepseek-ai/dsh-angel-account/package.json') return account
    throw new Error(path)
  }
  expect(() => verifyAngelPilotAccount('0.1.7-test.pilot.607', read)).toThrow(/engines.dsh/u)
  account.engines.dsh = version
  expect(() => verifyAngelPilotAccount('0.1.7-test.pilot.608', read)).not.toThrow()
  expect(() => verifyAngelPilotAccount('0.1.8-test.pilot.608', read)).toThrow()
})

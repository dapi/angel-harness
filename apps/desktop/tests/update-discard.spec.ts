import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppUpdater } from 'electron-updater'
import { discardDesktopUpdate } from '../src/updates/electron-updater/discard.ts'
import { recordUpdateCleanupFailure } from '../src/update-cleanup-log.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rm: vi.fn(actual.rm) }
})

const environment = vi.hoisted(() => ({ logs: '' }))
vi.mock('electron', () => ({ app: { getPath: () => environment.logs } }))
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

it('retires the target despite a removal failure and persists its exact filesystem warning', async () => {
  const root = await mkdtemp(join(tmpdir(), 'update-discard-'))
  roots.push(root)
  const pending = join(root, 'pending')
  environment.logs = join(root, 'logs')
  await mkdir(pending)
  const file = join(pending, 'old.zip')
  await writeFile(file, 'obsolete')
  const helper = { _file: file, _packageFile: file, versionInfo: {}, fileInfo: {},
    _downloadedFileInfo: {}, cacheDirForPendingUpdate: pending }
  const internal = { updateInfoAndProvider: {}, downloadedUpdateHelper: helper }
  const failure = Object.assign(new Error('file is locked'), { code: 'EPERM' })
  vi.mocked(fs.rm).mockRejectedValueOnce(failure)
  await discardDesktopUpdate(internal as object as AppUpdater)
  expect(internal.updateInfoAndProvider).toBeNull()
  expect(helper).toMatchObject({ _file: null, _packageFile: null, versionInfo: null, fileInfo: null, _downloadedFileInfo: null })
  expect(await readFile(file, 'utf8')).toBe('obsolete')
  const lines = (await readFile(join(environment.logs, 'update-cleanup.jsonl'), 'utf8')).trim().split('\n')
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(/"time":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/u)
  expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'update-cache-cleanup-failed', operation: 'remove', path: file,
    code: 'EPERM', reason: 'file is locked' })
})

it('does not retire a target that the native installer already owns', async () => {
  const internal = { squirrelDownloadedUpdate: true, updateInfoAndProvider: {} }
  await expect(discardDesktopUpdate(internal as object as AppUpdater)).rejects.toThrow('native installation already staged')
  expect(internal.updateInfoAndProvider).not.toBeNull()
})

it('reports log-write failure separately without restoring a retired target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'update-log-'))
  roots.push(root)
  const file = join(root, 'not-a-directory')
  await writeFile(file, 'sentinel')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  recordUpdateCleanupFailure(file, { operation: 'list', path: '/retired/cache', error: new Error('unreadable') })
  expect(error).toHaveBeenCalledWith('desktop update: could not persist cleanup warning',
    expect.objectContaining({ operation: 'list', path: '/retired/cache' }), expect.any(Error))
})

it.each([
  ['1.2.3', 'revoked', false],
  ['1.2.3', 'different baseline', true],
  ['1.2.4', 'revoked', true],
  [undefined, 'revoked', true],
] as const)('checks version %s and archive contents %s before deleting the macOS baseline', async (version, bytes, keep) => {
  const root = await mkdtemp(join(tmpdir(), 'update-baseline-'))
  roots.push(root)
  const pending = join(root, 'pending')
  environment.logs = join(root, 'logs')
  await mkdir(pending)
  const archive = join(root, 'update.zip')
  await writeFile(archive, bytes)
  await writeFile(join(pending, 'candidate.zip'), 'revoked')
  const helper = { cacheDir: root, cacheDirForPendingUpdate: pending, versionInfo: { version: '1.2.3' },
    _downloadedFileInfo: { sha512: createHash('sha512').update('revoked').digest('base64') } }
  await discardDesktopUpdate({ downloadedUpdateHelper: helper } as object as AppUpdater, version)
  expect(await fs.readdir(pending)).toEqual([])
  if (keep) expect(await readFile(archive, 'utf8')).toBe(bytes)
  else await expect(fs.stat(archive)).rejects.toMatchObject({ code: 'ENOENT' })
})

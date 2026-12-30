/** Retires electron-updater 6.x targets only after owned checks and downloads settle. */
import type { Server } from 'node:http'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { recordUpdateCleanupFailure } from '../../update-cleanup-log.ts'
import type { AppUpdater } from 'electron-updater'

// MacUpdater keeps a separate baseline for differential downloads outside pending/.
async function removeRevokedArchive(directory: string, expected: string): Promise<void> {
  const path = join(directory, 'update.zip')
  try {
    const file = await lstat(path)
    if (!file.isFile()) return
    const digest = createHash('sha512')
    for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer)
    if (digest.digest('base64') !== expected) return
    const current = await lstat(path)
    if (current.dev === file.dev && current.ino === file.ino && current.ctimeMs === file.ctimeMs) await rm(path)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      recordUpdateCleanupFailure(app.getPath('logs'), { operation: 'remove', path, error })
    }
  }
}

/**
 * Revoke the library's pending target and await macOS's local feed server closure.
 * This adapter depends on private electron-updater 6.x fields, covered by real-library tests.
 * autoInstallOnAppQuit must be false and quitAndInstall must not have been called.
 * @param updater - Settled updater owned by the Desktop coordinator.
 * @param revokedVersion Version explicitly denied by the admission service, absent for ordinary retirement.
 * @returns After old in-memory targets and the local feed server are retired; residual files only produce durable warnings.
 */
export async function discardDesktopUpdate(updater: AppUpdater, revokedVersion?: string): Promise<void> {
  // The dependency omits these private fields from its public integration declarations.
  const internal = updater as object as {
    updateInfoAndProvider: unknown
    downloadedUpdateHelper?: {
      _file: string | null
      _packageFile: string | null
      versionInfo: { version?: string } | null
      fileInfo: unknown
      _downloadedFileInfo: { sha512?: string } | null
      cacheDir: string
      cacheDirForPendingUpdate: string
    } | null
    server?: Server | null
    squirrelDownloadedUpdate?: boolean
  }
  if (internal.squirrelDownloadedUpdate === true) throw new Error('desktop update: native installation already staged')
  const server = internal.server
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => { if (error === undefined) resolve(); else reject(error) })
    })
  }
  internal.server = null
  internal.updateInfoAndProvider = null
  const helper = internal.downloadedUpdateHelper
  if (helper == null) return
  const digest = revokedVersion !== undefined && revokedVersion === helper.versionInfo?.version
    ? helper._downloadedFileInfo?.sha512 : undefined
  // Equivalent to the pinned helper's memory reset; its clear() silently swallows filesystem failures.
  helper._file = null
  helper._packageFile = null
  helper.versionInfo = null
  helper.fileInfo = null
  helper._downloadedFileInfo = null
  if (digest && helper.cacheDirForPendingUpdate === join(helper.cacheDir, 'pending')) {
    await removeRevokedArchive(helper.cacheDir, digest)
  }
  const directory = helper.cacheDirForPendingUpdate
  let names: string[]
  try { names = await readdir(directory) } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      recordUpdateCleanupFailure(app.getPath('logs'), { operation: 'list', path: directory, error })
    }
    return
  }
  for (const name of names) {
    const path = join(directory, name)
    try { await rm(path, { recursive: true, force: true }) } catch (error) {
      recordUpdateCleanupFailure(app.getPath('logs'), { operation: 'remove', path, error })
    }
  }
}

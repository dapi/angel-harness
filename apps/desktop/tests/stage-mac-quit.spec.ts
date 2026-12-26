import { EventEmitter } from 'node:events'
import type { AutoUpdater } from 'electron'
import { expect, it, vi } from 'vitest'
import { stageMacUpdateOnQuit } from '../src/updates/electron-updater/stage-mac-quit.ts'

it.each(['update-downloaded', 'update-not-available', 'error', 'timeout'] as const)(
  'cleans up native staging listeners after %s without calling native restart', async (terminal) => {
    vi.useFakeTimers()
    const events = new EventEmitter()
    const native = Object.assign(events, { checkForUpdates: vi.fn(), quitAndInstall: vi.fn(), setFeedURL: vi.fn(), getFeedURL: vi.fn() })
    try {
      const staging = stageMacUpdateOnQuit(native as AutoUpdater, 1_000).then(() => 'ready', () => 'failed')
      if (terminal === 'timeout') await vi.advanceTimersByTimeAsync(1_000)
      else events.emit(terminal, new Error('native staging failed'))
      expect(await staging).toBe(terminal === 'update-downloaded' ? 'ready' : 'failed')
      expect(native.checkForUpdates).toHaveBeenCalledOnce()
      expect(native.quitAndInstall).not.toHaveBeenCalled()
      for (const event of ['update-downloaded', 'update-not-available', 'error']) expect(events.listenerCount(event)).toBe(0)
      events.emit('update-downloaded')
      expect(native.quitAndInstall).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  },
)

import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import type { ClientRequest } from 'electron'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopUpdateHttpExecutor } from '../src/updates/electron-updater/http-executor.ts'

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => {}) }))
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'angel-transfer-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  await rm(dir, { recursive: true, force: true })
})

type Reply = [status: number, data: string, length: number, range?: string | undefined, reset?: boolean]
const cut: Reply = [200, 'abc', 6]
const rest: Reply = [206, 'def', 3, 'bytes 3-5/6']
const full: Reply = [200, 'abcdef', 6]

function transfer(...replies: Reply[]) {
  return start(undefined, replies)
}

function start(version: string | undefined, replies: Reply[], content = 'abcdef', route = 'file') {
  const ranges: string[] = []
  const executor = new DesktopUpdateHttpExecutor(5000, undefined, 'https://updates.example.test', () => version)
  const token = new EventEmitter() as Parameters<typeof executor.download>[2]['cancellationToken']
  const onProgress = vi.fn()
  vi.spyOn(ElectronHttpExecutor.prototype, 'createRequest').mockImplementation((options, callback) => {
    ranges.push((options as { headers: { Range?: string } }).headers.Range ?? 'full')
    const request = new EventEmitter() as ClientRequest
    return Object.assign(request, {
      abort() { request.emit('abort') },
      end() {
        const reply = replies.shift()
        if (!reply) throw new Error('Unexpected request')
        const [statusCode, data, length, range, reset] = reply
        async function* chunks() {
          yield Buffer.from(data)
          if (reset) {
            await vi.waitFor(async () => { expect((await stat(path)).size).toBe(data.length) })
            throw new Error('net::ERR_CONNECTION_RESET')
          }
        }
        const response = Object.assign(Readable.from(chunks()), {
          statusCode, headers: { 'content-length': String(length), 'content-range': range },
        })
        request.emit('response', response)
      },
    }).once('response', callback)
  })
  const path = join(dir, version ? 'pending' : '.', 'artifact')
  const result = executor.download(new URL(route, 'https://updates.example.test/'), path, {
    cancellationToken: token, onProgress, sha512: createHash('sha512').update(content).digest('base64'),
  })
  return { result, ranges, token, path, onProgress }
}

it('resumes from disk, backs off on a gateway outage and reports the full size', async () => {
  const t = transfer(cut, [503, '', 0], rest)
  await expect(t.result).resolves.toBe(t.path)
  expect(await readFile(t.path, 'utf8')).toBe('abcdef')
  expect(t.ranges).toEqual(['full', 'bytes=3-', 'bytes=3-'])
  expect(vi.mocked(wait).mock.calls.map(call => call[0])).toEqual([5000, 10000])
  expect(t.onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ transferred: 6, total: 6, percent: 100 }))
  expect(t.token.listenerCount('cancel')).toBe(0)
})

it('replaces the partial file when the server ignores Range', async () => {
  const t = transfer(cut, full)
  await t.result
  expect(await readFile(t.path, 'utf8')).toBe('abcdef')
})

it('restarts from zero after a rejected offset', async () => {
  const t = transfer(cut, [416, '', 0], full)
  await t.result
  expect(t.ranges).toEqual(['full', 'bytes=3-', 'full'])
})

it('rejects a shifted range and corrupted bytes without another request', async () => {
  await expect(transfer(cut, [206, 'def', 3, 'bytes 2-4/6']).result).rejects.toThrow('Invalid Angel')
  await expect(transfer(cut, [206, 'xyz', 3, 'bytes 3-5/6']).result).rejects.toThrow('SHA-512')
  await expect(transfer([403, '', 0]).result).rejects.toThrow('403')
})

it('caps retries and stops immediately on cancellation', async () => {
  const down: Reply = [502, '', 0]
  const t = transfer(down, down, down, down, down, down)
  await expect(t.result).rejects.toThrow('502')
  expect(t.ranges).toHaveLength(6)
  const cancelled = transfer(cut, rest)
  cancelled.token.emit('cancel')
  await expect(cancelled.result).rejects.toThrow()
  expect(cancelled.ranges).toEqual(['full'])
})

it('uses the actual flushed byte count after Electron resets a live response', async () => {
  const t = transfer([200, 'abc', 6, undefined, true], rest)
  await t.result
  expect(t.ranges).toEqual(['full', 'bytes=3-'])
  expect(await readFile(t.path, 'utf8')).toBe('abcdef')
})

async function leavePartial() {
  const pending = join(dir, 'pending')
  await mkdir(pending)
  const down: Reply = [503, '', 0]
  const first = start('1.2.3', [cut, down, down, down, down, down])
  await expect(first.result).rejects.toThrow('503')
  await rm(pending, { recursive: true })
  const files = await readdir(dir)
  expect(files).toHaveLength(1)
  const path = join(dir, String(files[0]))
  expect(await readFile(path, 'utf8')).toBe('abc')
  await mkdir(pending)
  return path
}

it('resumes after a fresh feed check and replacement of the updater pending directory', async () => {
  await leavePartial()
  const next = start('1.2.3', [rest])
  await next.result
  expect(next.ranges).toEqual(['bytes=3-'])
  expect(await readFile(next.path, 'utf8')).toBe('abcdef')
  expect(await readdir(dir)).toEqual(['pending'])
})

it.each([
  ['1.2.4', 'abcdef', 'file'],
  ['1.2.3', 'uvwxyz', 'file'],
  ['1.2.3', 'abcdef', 'other'],
] as const)('discards an unrelated partial for %s %s %s', async (version, content, route) => {
  await leavePartial()
  const next = start(version, [[200, content, 6]], content, route)
  await next.result
  expect(next.ranges).toEqual(['full'])
  expect(await readdir(dir)).toEqual(['pending'])
})

it('verifies a completed partial before handoff without downloading it again', async () => {
  await writeFile(await leavePartial(), 'abcdef')
  const next = start('1.2.3', [])
  await next.result
  expect(next.ranges).toEqual([])
  expect(await readFile(next.path, 'utf8')).toBe('abcdef')
})

it('restarts once if a saved prefix fails verification and never hands off corrupt bytes', async () => {
  await writeFile(await leavePartial(), 'xyz')
  const next = start('1.2.3', [rest, [200, 'broken', 6]])
  await expect(next.result).rejects.toThrow('SHA-512')
  expect(next.ranges).toEqual(['bytes=3-', 'full'])
  expect(await readdir(join(dir, 'pending'))).toEqual([])
  expect(await readdir(dir)).toEqual(['pending'])
})

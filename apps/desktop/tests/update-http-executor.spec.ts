import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientRequest } from 'electron'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { DesktopUpdateHttpExecutor } from '../src/updates/electron-updater/http-executor.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function fixture() {
  const request = Object.assign(new EventEmitter(), { abort: vi.fn(() => { request.emit('abort') }) })
  const reject = vi.fn()
  new DesktopUpdateHttpExecutor(1000).addErrorAndTimeoutHandlers(request as unknown as ClientRequest, reject)
  return { request, reject }
}

describe('Electron updater inactivity deadline', () => {
  it('refuses foreign and downgraded requests and prevents redirect or Host-header overrides', () => {
    const create = vi.spyOn(ElectronHttpExecutor.prototype, 'createRequest').mockImplementation(() => { throw new Error('transport boundary') })
    const executor = new DesktopUpdateHttpExecutor(1000, undefined, 'https://updates.example.test:8443')
    const callback = vi.fn()
    for (const options of [{ hostname: 'another.example.test', protocol: 'https:', port: 8443 },
      { hostname: 'updates.example.test', protocol: 'http:', port: 8443 },
      { hostname: 'updates.example.test', protocol: 'https:' }]) {
      expect(() => executor.createRequest(options, callback)).toThrow('outside the packaged Angel origin')
    }
    expect(create).not.toHaveBeenCalled()
    expect(() => executor.createRequest({ hostname: 'updates.example.test', protocol: 'https:', port: 8443,
      headers: { Host: 'another.example.test', Range: 'bytes=0-1' } }, callback)).toThrow('transport boundary')
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      redirect: 'error', host: 'updates.example.test:8443', headers: { Range: 'bytes=0-1' },
    }), callback)
  })
  it('uses the packaged authority for HTTPS on the default port', () => {
    const create = vi.spyOn(ElectronHttpExecutor.prototype, 'createRequest').mockImplementation(() => { throw new Error('transport boundary') })
    const executor = new DesktopUpdateHttpExecutor(1000, undefined, 'https://updates.example.test')
    expect(() => executor.createRequest({
      protocol: 'https:', hostname: 'updates.example.test', host: 'unexpected.example.test:9443', port: 443,
    }, vi.fn())).toThrow('transport boundary')
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ host: 'updates.example.test' }), expect.any(Function))
  })
  it('aborts a request that never receives headers without waiting for a Node socket event', async () => {
    const { request, reject } = fixture()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ETIMEDOUT' }))
    expect(request.abort).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refreshes the deadline on actual response bytes rather than timing out a long active download', async () => {
    const { request, reject } = fixture()
    const response = new EventEmitter()
    request.emit('response', response)
    for (let index = 0; index < 4; index++) {
      await vi.advanceTimersByTimeAsync(900)
      response.emit('data', Buffer.from('data'))
    }
    expect(reject).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reject).toHaveBeenCalledOnce()
    expect(response.listenerCount('data')).toBe(0)
  })

  it.each(['abort', 'error'])('removes the deadline on request %s', async (event) => {
    const { request, reject } = fixture()
    request.emit(event, new Error('transport failure'))
    const count = reject.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(request.abort).not.toHaveBeenCalled()
    expect(reject).toHaveBeenCalledTimes(count)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps waiting for headers after Electron closes the request writable stream', async () => {
    const { request, reject } = fixture()
    request.emit('finish')
    request.emit('close')
    await vi.advanceTimersByTimeAsync(1000)
    expect(reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ETIMEDOUT' }))
  })

  it('does not leave a deadline running while completed bytes undergo verification', async () => {
    const { request, reject } = fixture()
    const response = new EventEmitter()
    request.emit('response', response)
    response.emit('end')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reject).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([0, 999, 1.5, NaN, 2_147_483_648])('rejects invalid inactivity configuration: %s', (value) => {
    expect(() => new DesktopUpdateHttpExecutor(value)).toThrow('idle timeout')
  })
})

/** Resume a checked Angel artifact across network interruptions and Desktop restarts. */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as wait } from 'node:timers/promises'
import type { DesktopUpdateHttpExecutor } from './http-executor.ts'

type Options = Parameters<DesktopUpdateHttpExecutor['download']>[2]
type Transport = Pick<DesktopUpdateHttpExecutor, 'createRequest' | 'addErrorAndTimeoutHandlers'>
class Interrupted extends Error {}

function transient(error: unknown): boolean {
  if (error instanceof Interrupted) return true
  if (!(error instanceof Error)) return false
  const code = 'code' in error ? String(error.code) : ''
  return /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|ERR_STREAM_PREMATURE_CLOSE)$/.test(code)
    || /\bERR_(CONNECTION_(RESET|CLOSED|ABORTED|REFUSED|TIMED_OUT)|TIMED_OUT|NETWORK_CHANGED|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONTENT_LENGTH_MISMATCH|TUNNEL_CONNECTION_FAILED|PROXY_CONNECTION_FAILED|HTTP2_PROTOCOL_ERROR)\b/.test(code + ' ' + error.message)
}

// electron-updater removes pending files on startup and after failed tasks.
async function savedTransfer(directory: string, key: string) {
  let saved: { path: string; total: number; offset: number } | undefined
  for (const name of await readdir(directory)) {
    const match = /^angel-resume-([a-f0-9]{64})-([1-9][0-9]*)[.]part$/.exec(name)
    if (!match) continue
    const path = join(directory, name)
    const file = await lstat(path)
    if (file.isDirectory()) continue
    const total = Number(match[2])
    if (match[1] === key && !saved && file.isFile() && file.nlink === 1
      && Number.isSafeInteger(total) && file.size > 0 && file.size <= total) {
      saved = { path, total, offset: file.size }
    } else await rm(path, { force: true })
  }
  return saved
}

/**
 * Only a complete, hash-verified file reaches the updater.
 * @param transport Origin-locked Electron transport with its existing inactivity deadline.
 * @param url Immutable artifact URL from the checked feed.
 * @param destination Temporary path owned by electron-updater.
 * @param options Expected SHA-512, progress callback and cancellation token.
 * @param version Freshly checked version, required to reuse a partial file across launches.
 * @returns The verified temporary path.
 */
export async function downloadAngelArtifact(transport: Transport, url: URL, destination: string,
  options: Options, version?: string): Promise<string> {
  const expected = options.sha512
  if (!expected) throw new Error('Missing Angel update SHA-512')
  const pending = dirname(destination)
  const directory = dirname(pending)
  const key = version && basename(pending) === 'pending'
    ? createHash('sha256').update(JSON.stringify([version, url.href, expected])).digest('hex') : undefined
  const controller = new AbortController()
  const { signal } = controller
  const cancel = (): void => { controller.abort() }
  const token = options.cancellationToken
  token.on('cancel', cancel)
  if (token.cancelled) cancel()
  let total: number | undefined
  let offset = 0
  let partial = destination
  let restored = false

  function attempt(): Promise<void> {
    let abort: (() => void) | undefined
    return new Promise<void>((resolve, reject) => {
      let body: Readable | undefined
      let failure: Error | undefined
      const fail = (error: Error): void => {
        failure ??= error
        if (body) body.destroy(error)
        else reject(error)
      }
      const headers = { ...options.headers, ...(offset ? { Range: `bytes=${offset}-` } : {}) }
      const request = transport.createRequest({
        protocol: url.protocol, hostname: url.hostname, ...(url.port && { port: url.port }),
        path: url.pathname + url.search, headers,
      }, (response) => {
        const status = response.statusCode
        const length = Number(response.headers['content-length'])
        if (status === 200) {
          restored = false
          offset = 0
          total = length
        } else if (status === 416 && offset) {
          offset = 0
          total = undefined
          reject(new Interrupted('Range unavailable'))
          request.abort()
          return
        } else if (status !== 206 || !offset || !total || length !== total - offset
          || response.headers['content-range'] !== `bytes ${offset}-${total - 1}/${total}`) {
          const message = `Invalid Angel update response (HTTP ${status})`
          reject([408, 429, 500, 502, 503, 504].includes(status) ? new Interrupted(message) : new Error(message))
          request.abort()
          return
        }
        if (!(response instanceof Readable) || !Number.isSafeInteger(length) || length <= 0 || !total) {
          reject(new Error('Invalid Angel update body'))
          request.abort()
          return
        }
        body = response
        const size = total
        let received = offset
        let last = offset
        let time = performance.now()
        const meter = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            received += chunk.length
            if (received > size) { done(new Error('Oversized Angel update')); return }
            const now = performance.now()
            if (now - time >= 1000 || received === size) {
              const delta = received - last
              options.onProgress?.({ total: size, transferred: received, percent: received * 100 / size,
                delta, bytesPerSecond: Math.round(delta * 1000 / Math.max(1, now - time)) })
              last = received
              time = now
            }
            done(null, chunk)
          },
        })
        response.once('aborted', () => { fail(new Interrupted('Update response aborted')) })
        const previous = partial
        if (key) partial = join(directory, `angel-resume-${key}-${size}.part`)
        const flags = offset ? 'a' : partial === previous ? 'w' : 'wx'
        const output = createWriteStream(partial, { flags, mode: 0o600 })
        void pipeline(body, meter, output, { signal }).then(() => {
          if (failure) reject(failure)
          else if (received !== size) reject(new Interrupted('Incomplete Angel update'))
          else resolve()
        }, (error: unknown) => { reject(failure ?? (error instanceof Error ? error : new Error(String(error)))) })
      })
      abort = (): void => { fail(new Error('Update cancelled')); request.abort() }
      signal.addEventListener('abort', abort, { once: true })
      transport.addErrorAndTimeoutHandlers(request, fail)
      request.end()
    }).finally(() => {
      if (abort) signal.removeEventListener('abort', abort)
    })
  }

  try {
    const saved = key ? await savedTransfer(directory, key) : undefined
    if (saved) {
      partial = saved.path
      total = saved.total
      offset = saved.offset
      restored = true
    }
    for (;;) {
      await receive()
      const digest = createHash('sha512')
      for await (const chunk of createReadStream(partial, { signal })) digest.update(chunk as Buffer)
      signal.throwIfAborted()
      if (digest.digest('base64') === expected) {
        if (saved && saved.path !== partial) await rm(saved.path, { force: true })
        if (partial !== destination) await rename(partial, destination)
        return destination
      }
      await rm(partial, { force: true })
      if (!restored) throw new Error('Angel update SHA-512 mismatch')
      // A stale or damaged prefix must not poison all future attempts.
      restored = false
      offset = 0
      total = undefined
    }
  } finally {
    token.off('cancel', cancel)
  }

  async function receive(): Promise<void> {
    for (let retry = 0; ; retry++) {
      signal.throwIfAborted()
      if (offset === total) return
      try {
        await attempt()
        break
      } catch (error) {
        if (signal.aborted || retry >= 5 || !transient(error)) throw error
        await wait(5000 * 2 ** retry, undefined, { signal })
        if (total) {
          offset = (await stat(partial)).size
          if (offset === total) break
        }
      }
    }
  }
}

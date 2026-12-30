/** Retry an Angel artifact inside one electron-updater task, before it clears its temporary file. */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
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

/**
 * Keep the partial file private to this transfer. Only a complete, hash-verified file reaches the updater.
 * @param transport Origin-locked Electron transport with its existing inactivity deadline.
 * @param url Immutable artifact URL from the checked feed.
 * @param destination Temporary path owned by electron-updater.
 * @param options Expected SHA-512, progress callback and cancellation token.
 * @returns The verified temporary path.
 */
export async function downloadAngelArtifact(transport: Transport, url: URL, destination: string, options: Options): Promise<string> {
  const expected = options.sha512
  if (!expected) throw new Error('Missing Angel update SHA-512')
  const controller = new AbortController()
  const { signal } = controller
  const cancel = (): void => { controller.abort() }
  const token = options.cancellationToken
  token.on('cancel', cancel)
  if (token.cancelled) cancel()
  let total: number | undefined
  let offset = 0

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
        const output = createWriteStream(destination, { flags: offset ? 'a' : 'w', mode: 0o600 })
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
    for (let retry = 0; ; retry++) {
      signal.throwIfAborted()
      try {
        await attempt()
        break
      } catch (error) {
        if (signal.aborted || retry >= 5 || !transient(error)) throw error
        await wait(5000 * 2 ** retry, undefined, { signal })
        if (total) {
          offset = (await stat(destination)).size
          if (offset === total) break
        }
      }
    }
    const digest = createHash('sha512')
    for await (const chunk of createReadStream(destination, { signal })) digest.update(chunk as Buffer)
    if (digest.digest('base64') !== expected) throw new Error('Angel update SHA-512 mismatch')
    return destination
  } finally {
    token.off('cancel', cancel)
  }
}

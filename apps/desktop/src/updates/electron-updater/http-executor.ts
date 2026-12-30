/** Electron-native inactivity deadlines for updater checks, full downloads, and blockmap requests. */
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import type { ClientRequest, IncomingMessage } from 'electron'
import { downloadAngelArtifact } from './resumable.ts'
import type { RequestOptions } from 'node:http'

/** Retains electron-updater transport and proxy handling while bounding silent connections. */
export class DesktopUpdateHttpExecutor extends ElectronHttpExecutor {
  /**
   * @param idleTimeoutMs - Maximum silence before headers or between response chunks, not a total download deadline.
   * @param proxyLogin - Existing updater login event forwarding.
   * @param origin - Fixed Angel HTTPS origin; omitted for the legacy updater. Angel requests cannot redirect.
   * @param checkedVersion Current target confirmed by the latest feed check.
   */
  constructor(private readonly idleTimeoutMs: number, proxyLogin?: ConstructorParameters<typeof ElectronHttpExecutor>[0],
    private readonly origin?: string, private readonly checkedVersion?: () => string | undefined) {
    super(proxyLogin)
    if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1000 || idleTimeoutMs > 2_147_483_647) {
      throw new Error('desktop update: HTTP idle timeout must be an integer from 1000 through 2147483647')
    }
  }

  override download(url: URL, destination: string, options: Parameters<ElectronHttpExecutor['download']>[2]): Promise<string> {
    if (this.origin === undefined || !options.sha512) return super.download(url, destination, options)
    if (url.origin !== this.origin) return Promise.reject(new Error('desktop update: request outside the packaged Angel origin'))
    return downloadAngelArtifact(this, url, destination, options, this.checkedVersion?.())
  }

  override createRequest(options: RequestOptions, callback: (response: IncomingMessage) => void): ClientRequest {
    if (this.origin === undefined) return super.createRequest(options, callback)
    const hostname = options.hostname
    if (hostname === undefined || options.protocol !== 'https:'
      || new URL(`https://${hostname}${options.port === undefined ? '' : `:${options.port}`}`).origin !== this.origin) {
      throw new Error('desktop update: request outside the packaged Angel origin')
    }
    // Electron's error mode prevents differential requests from following redirects directly.
    const headers = Object.fromEntries(Object.entries(options.headers ?? {}).filter(([name]) => name.toLowerCase() !== 'host'))
    // Electron uses host verbatim and ignores the separate port when host is set.
    const fixedOptions = { ...options, headers, host: new URL(this.origin).host, redirect: 'error' }
    return super.createRequest(fixedOptions, callback)
  }

  override addErrorAndTimeoutHandlers(request: ClientRequest, reject: (error: Error) => void): void {
    // The upstream socket timer is for Node HTTP; Electron ClientRequest has response/close events instead.
    super.addErrorAndTimeoutHandlers(request, reject, this.idleTimeoutMs)
    let response: IncomingMessage | undefined
    let timer: ReturnType<typeof setTimeout>
    const stop = (): void => {
      clearTimeout(timer)
      request.off('response', onResponse)
      request.off('abort', stop)
      request.off('error', stop)
      response?.off('data', refresh)
      response?.off('end', stop)
      response?.off('error', stop)
    }
    const refresh = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        reject(Object.assign(new Error('Desktop update connection timed out'), { code: 'ETIMEDOUT' }))
        request.abort()
      }, this.idleTimeoutMs)
    }
    const onResponse = (incoming: IncomingMessage): void => {
      response = incoming
      response.on('data', refresh)
      response.once('end', stop)
      response.once('error', stop)
      refresh()
    }
    request.once('response', onResponse)
    // Electron 44 can emit writable close after finish, before response headers arrive.
    request.once('abort', stop)
    request.once('error', stop)
    refresh()
  }
}

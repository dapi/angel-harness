/** Host-only persistence for Angel OAuth grants. */
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { constants } from 'node:fs'
import { mkdir, rmdir, open, stat, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, isAbsolute } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'

/** Host-only persisted grant; never include this object in UI snapshots. */
export interface Grant {
  issuer: string
  subject: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  invitationPending?: boolean
  organization?: import('./organizations.ts').OrganizationSelection | null
}
/** A private grant store. Only a confirmed absent or empty record loads as undefined. */
export interface SecureStore {
  load(): Promise<Grant | undefined>
  save(grant: Grant): Promise<void>
  delete(): Promise<void>
  blockReuse(): Promise<void>
}
type StoreFailure = 'ANGEL_STORE_UNAVAILABLE' | 'ANGEL_STORE_WRITE_FAILED' | 'ANGEL_STORE_DELETE_FAILED'

class SecureStoreError extends HarnessError {
  constructor(message: string, code: StoreFailure) {
    super(message, code)
    this.name = 'SecureStoreError'
  }
}

/** A token-free tombstone forbids automatic restore but permits a new explicit login. */
export class DiscardedGrantError extends Error {
  constructor() {
    super('Stored authorization was discarded; sign in again')
  }
}

/** Run one pass command; arguments are public and input/output may contain a grant. */
export type Runner = (args: string[], input?: string) => Promise<{ code: number; stdout: string }>

/**
 * Run pass without a shell.
 * @param args - Command and entry name.
 * @param input - Optional grant piped to standard input.
 * @returns Exit code and captured output.
 */
export const runPass: Runner = (args, input) =>
  new Promise((resolve, reject) => {
    const child = spawn('pass', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let exceeded = false,
      timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, 10_000)
    timer.unref()
    child.stdout.on('data', (part) => {
      stdout += part
      if (stdout.length > 65536) {
        exceeded = true
        child.kill('SIGKILL')
      }
    })
    child.stderr.resume()
    child.on('error', () => {
      clearTimeout(timer)
      reject(new Error('Secure credential store unavailable'))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: exceeded || timedOut ? 1 : (code ?? 1), stdout: exceeded || timedOut ? '' : stdout })
    })
    child.stdin.on('error', () => {
      /* Process exit is reported by close; no secret diagnostics. */
    })
    child.stdin.end(input)
  })

const owner = 'angel-oauth-v1'
const empty = 'angel-oauth-empty-v1'
const discarded = Symbol('discarded')
const maxGrantBytes = 65536

interface RecordStore {
  read(): Promise<string | undefined>
  write(record: string): Promise<void>
  erase(): Promise<void>
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function validEntry(entry: string): boolean {
  return /^angel\/oauth\/[a-zA-Z0-9_-]+$/.test(entry)
}

interface ProfileClaim {
  tombstone: string
  release(): Promise<void>
}

async function claimPass(entry: string, privateRuntimeDir: string): Promise<ProfileClaim> {
  if (!validEntry(entry) || !isAbsolute(privateRuntimeDir))
    throw new Error('Dedicated Angel credential entry and runtime directory required')
  await mkdir(privateRuntimeDir, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(entry).digest('hex')
  const lockPath = join(privateRuntimeDir, `${key}.lock`)
  try {
    await mkdir(lockPath, { mode: 0o700 })
  } catch {
    throw new Error('Credential profile already owned or runtime lock unavailable')
  }
  return { release: () => rmdir(lockPath), tombstone: join(privateRuntimeDir, `${key}.signedout`) }
}

async function claimKeychain(entry: string, privateRuntimeDir: string): Promise<ProfileClaim> {
  await mkdir(privateRuntimeDir, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(keychainService).update('\0').update(entry).digest('hex')
  if (process.platform === 'win32') {
    // A local named pipe holds no data. Windows releases it even after a Host crash.
    const name = createHash('sha256').update(privateRuntimeDir.toLowerCase()).update(key).digest('hex')
    const lock = createServer(socket => socket.destroy())
    await new Promise<void>((resolve, reject) => {
      lock.once('error', reject)
      lock.listen('\\\\.\\pipe\\angel-account-' + name, () => {
        lock.off('error', reject)
        resolve()
      })
    })
    lock.unref()
    return {
      release: () => new Promise<void>(resolve => lock.close(() => resolve())),
      tombstone: join(privateRuntimeDir, key + '.signedout'),
    }
  }
  const path = join(privateRuntimeDir, `${key}.lock`)
  const handle = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    const file = await handle.stat({ bigint: true })
    if (!file.isFile() || (file.mode & 0o077n) !== 0n || file.nlink !== 1n) throw new Error('Unsafe credential lock file')
    await tryLockExclusive(handle.fd)
    const current = await stat(path, { bigint: true })
    if (file.ino !== current.ino || file.dev !== current.dev) throw new Error('Credential lock file replaced')
  } catch {
    await handle.close()
    throw new SecureStoreError('Credential profile already owned or runtime lock unavailable', 'ANGEL_STORE_UNAVAILABLE')
  }
  // Keep the inode. Closing the descriptor or exiting the process releases the lock.
  return { release: () => handle.close(), tombstone: join(privateRuntimeDir, `${key}.signedout`) }
}

class OwnedGrantStore implements SecureStore {
  private closing?: Promise<void>
  private pending = Promise.resolve()
  private testBlocked = false
  constructor(
    private readonly records: RecordStore,
    private readonly locality?: ProfileClaim,
  ) {}

  private operate<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Credential profile disposed'))
    const pending = this.pending.then(operation)
    this.pending = pending.then(
      () => {},
      () => {
        /* The caller receives the failure; later operations still run. */
      },
    )
    return pending
  }

  /** Reject new work and release the profile lock only after accepted operations settle. */
  dispose(): Promise<void> {
    return (this.closing ??= this.pending.then(async () => {
      if (this.locality) await this.locality.release()
    }))
  }

  private async readGrant(): Promise<Grant | undefined | typeof discarded> {
    const value = await this.records.read()
    if (value === undefined || value.trim() === empty) return undefined
    if (value.trim() === 'angel-oauth-invalid-v1') return discarded
    try {
      if (Buffer.byteLength(value) > maxGrantBytes) throw new Error()
      const record = JSON.parse(value) as { owner?: unknown; grant?: Partial<Grant> }
      const grant = record.grant
      if (
        record.owner !== owner ||
        !grant ||
        typeof grant.issuer !== 'string' ||
        typeof grant.subject !== 'string' ||
        typeof grant.accessToken !== 'string' ||
        typeof grant.refreshToken !== 'string' ||
        typeof grant.expiresAt !== 'number' ||
        !Number.isFinite(grant.expiresAt) ||
        (grant.organization != null && (typeof grant.organization.id !== 'string' ||
          !/^angel-org-[a-f0-9]{32}$/.test(grant.organization.id) || typeof grant.organization.contextId !== 'string' ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(grant.organization.contextId))) ||
        (grant.invitationPending !== undefined && typeof grant.invitationPending !== 'boolean')
      )
        throw new Error()
      return {
        issuer: grant.issuer,
        subject: grant.subject,
        accessToken: grant.accessToken,
        refreshToken: grant.refreshToken,
        expiresAt: grant.expiresAt,
        ...(grant.organization !== undefined ? { organization: grant.organization } : {}),
        ...(grant.invitationPending !== undefined ? { invitationPending: grant.invitationPending } : {}),
      }
    } catch {
      throw new Error('Secure credential entry is not an Angel grant')
    }
  }

  load(): Promise<Grant | undefined> {
    return this.operate(async () => {
      if (this.locality) {
        try {
          await stat(this.locality.tombstone)
          throw new DiscardedGrantError()
        } catch (error) {
          if (!isMissing(error)) throw error
        }
      } else if (this.testBlocked) throw new DiscardedGrantError()
      const grant = await this.readGrant()
      if (grant === discarded) throw new DiscardedGrantError()
      return grant
    })
  }

  save(grant: Grant): Promise<void> {
    return this.operate(async () => {
      await this.readGrant() // Do not replace an unrelated item even when restore was blocked.
      const record = JSON.stringify({ owner, grant }) + '\n'
      if (Buffer.byteLength(record) > maxGrantBytes) throw new Error('Secure credential entry exceeds size limit')
      await this.records.write(record)
      if (this.locality) {
        try {
          await unlink(this.locality.tombstone)
        } catch (error) {
          if (!isMissing(error)) throw error
        }
      }
      this.testBlocked = false
    })
  }

  delete(): Promise<void> {
    return this.operate(async () => {
      await this.readGrant()
      await this.records.erase()
    })
  }

  blockReuse(): Promise<void> {
    return this.operate(async () => {
      if (this.locality) {
        const { tombstone } = this.locality
        const marker = await open(tombstone, 'w', 0o600)
        try {
          await marker.writeFile('signedout\n')
          await marker.sync()
        } finally {
          await marker.close()
        }
        // Windows cannot fsync directory descriptors. The marker itself was flushed above.
        if (process.platform === 'win32') return
        const directory = await open(dirname(tombstone), 'r')
        try {
          await directory.sync()
        } finally {
          await directory.close()
        }
      } else this.testBlocked = true
    })
  }
}

function passRecords(entry: string, run: Runner): RecordStore {
  return {
    async read() {
      // A nonzero exit does not distinguish a missing entry from unavailable GPG.
      const result = await run(['show', entry])
      if (result.code !== 0) throw new Error('Secure credential entry unavailable; initialize or unlock pass')
      return result.stdout
    },
    async write(record) {
      const result = await run(['insert', '--multiline', '--force', entry], record)
      if (result.code !== 0) throw new Error('Secure credential write failed')
    },
    async erase() {
      // Keep the expressly initialized entry, without its grant.
      const result = await run(['insert', '--multiline', '--force', entry], `${empty}\n`)
      if (result.code !== 0) throw new Error('Secure credential deletion failed')
    },
  }
}

/** An explicitly initialized pass entry. */
export class PassGrantStore extends OwnedGrantStore {
  private constructor(records: RecordStore, locality?: ProfileClaim) {
    super(records, locality)
  }

  /** Claim a pass profile until disposal; never create missing entries implicitly.
   * @param entry Dedicated profile identity used by pass and the process lock.
   * @param privateRuntimeDir Canonical, absolute profile lock and tombstone directory shared by all Hosts.
   * @param run Optional pass runner; defaults to the real pass CLI.
   * @returns The owned profile store.
   */
  static async open(entry: string, privateRuntimeDir: string, run: Runner = runPass): Promise<PassGrantStore> {
    return new PassGrantStore(passRecords(entry, run), await claimPass(entry, privateRuntimeDir))
  }

  /** Construct an in-memory lock/tombstone fixture only.
   * @param entry Dedicated profile identity.
   * @param run Fixture runner; never call real pass here.
   * @returns An unclaimed store for unit tests.
   */
  static forTest(entry: string, run: Runner): PassGrantStore {
    if (!validEntry(entry)) throw new Error('Dedicated Angel credential entry required')
    return new PassGrantStore(passRecords(entry, run))
  }
}

interface KeychainEntry {
  getPassword(): Promise<string | null>
  setPassword(value: string): Promise<void>
  deleteCredential(): Promise<boolean>
}

type OpenKeychainEntry = (service: string, account: string) => Promise<KeychainEntry>
const keychainService = 'com.angelagency.harness.oauth.v1'

function helperRequest(operation: 'read' | 'write' | 'erase', value = ''): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const finish = (ok: boolean, data: unknown) => {
      clearTimeout(timer)
      process.off('message', receive)
      process.off('disconnect', fail)
      if (ok && (data === null || (typeof data === 'string' && Buffer.byteLength(data) <= maxGrantBytes))) resolve(data)
      else reject(new Error('Angel Keychain helper unavailable'))
    }
    const fail = () => finish(false, null)
    const receive = (message: unknown) => {
      if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'angel-keychain-result'
        || !('id' in message) || message.id !== id) return
      finish('ok' in message && message.ok === true, 'value' in message ? message.value : undefined)
    }
    const timer = setTimeout(fail, 180_000)
    if (!process.connected || !process.send) return fail()
    process.on('message', receive)
    process.once('disconnect', fail)
    try {
      process.send({ type: 'angel-keychain', id, operation, value }, (error) => { if (error) fail() })
    } catch { fail() }
  })
}

async function openKeychainEntry(service: string, account: string): Promise<KeychainEntry> {
  const windows = process.platform === 'win32' && process.arch === 'x64' && process.env.ANGEL_DESKTOP_DPAPI === '1'
  const xpc = process.platform === 'darwin' && process.env.ANGEL_DESKTOP_KEYCHAIN_XPC === '1'
  if ((windows || xpc) && account === 'angel/oauth/gateway-desktop-authentik') {
    return {
      getPassword: () => helperRequest('read'),
      async setPassword(value) { await helperRequest('write', value) },
      async deleteCredential() { await helperRequest('erase'); return true },
    }
  }
  if (process.platform !== 'darwin') throw new Error('Desktop storage unavailable')
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry(service, account)
}

/** A private Desktop grant in macOS Keychain or Windows DPAPI storage. */
export class KeychainGrantStore extends OwnedGrantStore {
  private constructor(records: RecordStore, locality: ProfileClaim) {
    super(records, locality)
  }

  /** Claim a Keychain profile without creating an item until the first successful login.
   * @param entry Dedicated profile identity used for the Keychain account and the process lock.
   * @param privateRuntimeDir Canonical, absolute profile lock and tombstone directory shared by all Hosts.
   * @param openEntry Optional fixture adapter; defaults to the macOS native Keychain binding.
   * @returns The owned profile store. No other backend is consulted if Keychain is unavailable.
   */
  static async open(
    entry: string,
    privateRuntimeDir: string,
    openEntry: OpenKeychainEntry = openKeychainEntry,
  ): Promise<KeychainGrantStore> {
    if (!validEntry(entry) || !isAbsolute(privateRuntimeDir))
      throw new Error('Dedicated Angel credential entry and runtime directory required')
    let item: KeychainEntry
    try {
      item = await openEntry(keychainService, entry)
    } catch {
      throw new SecureStoreError('Desktop credential store unavailable', 'ANGEL_STORE_UNAVAILABLE')
    }
    return new KeychainGrantStore(
      {
        async read() {
          try {
            return (await item.getPassword()) ?? undefined
          } catch {
            throw new SecureStoreError(
              process.platform === 'win32'
                ? 'Windows credential store entry unavailable'
                : 'macOS Keychain entry unavailable; unlock the login Keychain and retry',
              'ANGEL_STORE_UNAVAILABLE',
            )
          }
        },
        async write(record) {
          try {
            await item.setPassword(record)
          } catch {
            throw new SecureStoreError('Desktop credential store credential write failed', 'ANGEL_STORE_WRITE_FAILED')
          }
        },
        async erase() {
          try {
            await item.deleteCredential()
          } catch {
            throw new SecureStoreError('Desktop credential store credential deletion failed', 'ANGEL_STORE_DELETE_FAILED')
          }
        },
      },
      await claimKeychain(entry, privateRuntimeDir),
    )
  }
}

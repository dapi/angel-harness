/** Windows runner only. Exercise real Electron DPAPI and the Host pipe with a synthetic grant. */
import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'

assert.equal(process.platform, 'win32')
const root = mkdtempSync(join(tmpdir(), 'angel-win-smoke-'))
const desktop = resolve('apps/desktop')
const targets = join(desktop, '.desktop-build/targets/win-x64')
const electron = join(targets, 'electron/electron.exe')
const modulePath = pathToFileURL(resolve('packages/bundle/angel-account/src/secure-store.ts')).href
const childCode = `
  import assert from 'node:assert/strict'
  import { KeychainGrantStore, DiscardedGrantError } from '${modulePath}'
  const open = () => KeychainGrantStore.open('angel/oauth/gateway-desktop-authentik', process.env.TEST_PROFILE)
  const store = await open()
  const grant = {issuer:'fixture',subject:'synthetic',accessToken:'qa-access',refreshToken:'qa-refresh',expiresAt:123}
  try {
    if (process.env.TEST_ACTION === 'save') {
      assert.equal(await store.load(), undefined)
      await assert.rejects(open())
      await store.save(grant)
    } else if (process.env.TEST_ACTION === 'restore') {
      assert.deepEqual(await store.load(), grant)
      await store.blockReuse()
    } else {
      await assert.rejects(store.load(), DiscardedGrantError)
      await store.delete()
    }
  } finally { await store.dispose() }
`
const broker = readFileSync(join(desktop, 'src/angel-keychain.ts'), 'utf8')
writeFileSync(join(root, 'broker.mjs'), stripTypeScriptTypes(broker))
writeFileSync(join(root, 'main.cjs'), `
  const { app, safeStorage } = require('electron')
  const { spawn } = require('node:child_process')
  const path = require('node:path')
  const fs = require('node:fs')
  const assert = require('node:assert/strict')
  app.setPath('userData', __dirname)
  app.whenReady().then(async () => {
    const { answerAngelKeychain, windowsExchange } = await import('./broker.mjs')
    const file = path.join(__dirname,'fixture.dpapi')
    assert(safeStorage.isEncryptionAvailable())
    for (const action of ['save','restore','erase']) {
      const host = spawn(process.env.TEST_NODE,['--import','tsx/esm','--input-type=module','-e',${JSON.stringify(childCode)}],{
        env:{...process.env,TEST_PROFILE:__dirname,TEST_ACTION:action,ANGEL_DESKTOP_DPAPI:'1'},
        stdio:['ignore','inherit','inherit','ipc']
      })
      host.on('message', message => answerAngelKeychain(host,message,(op,val)=>windowsExchange(file,safeStorage,op,val)))
      await new Promise((resolve,reject)=>{host.once('error',reject);host.once('exit',code=>code===0?resolve():reject(Error(action)))})
      if(action==='erase') assert(!fs.existsSync(file))
      else {
        const bytes=fs.readFileSync(file)
        assert(!bytes.includes('qa-access')&&!bytes.includes('qa-refresh'))
      }
    }
    app.exit(0)
  }).catch(error => { console.error(error.message);app.exit(1) })
`)
function launch(exe,args,env,timeout,ready) {
  return new Promise((resolve,reject) => {
    const child = spawn(exe,args,{env,stdio:'inherit'})
    let passed=false
    const stop = () => {
      if (!child.pid || child.exitCode !== null) return
      const result = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10000, stdio: 'ignore' })
      if (result.status !== 0) child.kill()
    }
    const timer=setTimeout(stop,timeout)
    const poll=ready&&setInterval(()=>{
      if (!passed && ready()) { passed=true; stop() }
    },500)
    child.once('error', error => { clearTimeout(timer);clearInterval(poll);reject(error) })
    child.once('exit',code=>{
      clearTimeout(timer)
      clearInterval(poll)
      if (ready ? passed : code===0) resolve()
      else reject(new Error('Windows desktop smoke failed with exit '+code))
    })
  })
}
try {
  await launch(electron,[join(root,'main.cjs')],{...process.env,TEST_NODE:process.execPath},90000)
  console.log('DPAPI save, restart, restore, lock, sign-out and erase passed')
  const profile = join(root,'dsh/profiles/desktop/package.json')
  const app = join(targets,'unsigned-artifacts/win-unpacked/Angel Harness.exe')
  await launch(app,['--user-data-dir='+join(root,'profile')],{...process.env,DSH_HOME:join(root,'dsh'),DSH_AGENTS_HOME:join(root,'agents')},90000,()=>{
    try {
      const pkg=JSON.parse(readFileSync(profile,'utf8'))
      return pkg.dshDesktopManagedAccount===true && pkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-angel-account')
    } catch { return false }
  })
  console.log('Packaged Windows Desktop enrolled Angel Account without configuration')
} finally {
  rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:200})
}

/** Set the product version in a disposable Angel release checkout. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { releasedManifests, runVersionCheck } from './verify-version-sync.ts'

/** Plan all edits before writing so a malformed manifest cannot leave a partial bump. */
export function syncAngelVersion(root: string, version: string): void {
  if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version)) throw new Error('Expected a stable product version')
  const account = 'packages/bundle/angel-account/package.json'
  const paths = releasedManifests(root)
  if (!paths.includes(account)) throw new Error('Missing Angel Account manifest')
  const edits = ['package.json', ...paths].map((path) => {
    const file = join(root, path)
    const original = readFileSync(file, 'utf8')
    const before = JSON.parse(original)
    let text = original.replace(/("version"\s*:\s*")[^"]+"/u, `$1${version}"`)
    before.version = version
    if (path === account) {
      text = text.replace(/("engines"\s*:\s*\{[^{}]*?"dsh"\s*:\s*")[^"]+"/u, `$1${version}"`)
      before.engines.dsh = version
    }
    if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(before)) throw new Error(`Cannot synchronize ${path}`)
    return { file, text, original }
  })
  for (const { file, text, original } of edits) if (text !== original) writeFileSync(file, text)
  const result = runVersionCheck(root)
  if (!result.ok) throw new Error(result.lines.join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  syncAngelVersion(resolve(import.meta.dirname, '..'), process.argv[2] ?? '')
}

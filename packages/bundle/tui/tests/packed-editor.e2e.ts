import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execaSync } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const builtIndex = join(packageDir, 'lib', 'index.js')
let packDir = ''

function tarFiles(tarball: Buffer): Map<string, Buffer> {
  const archive = gunzipSync(tarball)
  const files = new Map<string, Buffer>()
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512)
    const nameEnd = header.indexOf(0)
    if (nameEnd === 0) break
    const name = header.subarray(0, nameEnd).toString('utf8')
    const sizeText = header.subarray(124, 136).toString('ascii').replaceAll('\0', '').trim()
    const size = Number.parseInt(sizeText || '0', 8)
    const bodyStart = offset + 512
    files.set(name, archive.subarray(bodyStart, bodyStart + size))
    offset = bodyStart + Math.ceil(size / 512) * 512
  }
  return files
}

afterEach(async () => {
  if (packDir !== '') await rm(packDir, { recursive: true, force: true })
  packDir = ''
})

describe.skipIf(!existsSync(builtIndex))('packed TUI Editor portability', () => {
  it('ships the patched Editor while keeping pi-tui terminal code external', () => {
    packDir = mkdtempSync(join(tmpdir(), 'dsh-tui-pack-'))
    const pack = execaSync('pnpm', [
      'pack',
      '--pack-destination',
      packDir,
    ], {
      cwd: packageDir,
      timeout: 120_000,
      reject: false,
    })
    expect(pack.exitCode, `pnpm pack failed:\n${pack.stdout}\n${pack.stderr}`).toBe(0)
    const packedPath = pack.stdout.trim().split(/\r?\n/).at(-1)
    expect(packedPath).toBeDefined()
    const tarball = readFileSync(isAbsolute(packedPath!) ? packedPath! : resolve(packageDir, packedPath!))
    const files = tarFiles(tarball)
    const runtime = files.get('package/lib/index.js')?.toString('utf8')
    const manifestText = files.get('package/package.json')?.toString('utf8')
    expect(runtime).toBeDefined()
    expect(manifestText).toBeDefined()

    const piTuiImport = runtime!.match(
      /import\s*\{([^}]+)\}\s*from\s*["']@earendil-works\/pi-tui["'];/,
    )
    expect(piTuiImport?.[1]).toContain('ProcessTerminal')
    expect(piTuiImport?.[1]?.split(',').map(name => name.trim())).not.toContain('Editor')
    expect(runtime).toContain('setPrompt(prompt)')
    expect(runtime).toContain('Editor prompt prefixes must have equal visible widths')
    expect(runtime).not.toMatch(/from\s*["']@earendil-works\/pi-tui\/dist\/components\/editor\.js["']/)
    expect(runtime).not.toMatch(/from\s*["']get-east-asian-width["']/)

    const manifest = JSON.parse(manifestText!) as {
      dependencies?: Record<string, string>
      bundledDependencies?: string[]
    }
    expect(manifest.dependencies?.['@earendil-works/pi-tui']).toBe('0.80.7')
    expect(manifest.bundledDependencies).toBeUndefined()
  })
})

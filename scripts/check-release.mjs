import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { once } from 'node:events'
import { gzipSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'

const binary = process.env.RELEASE_BINARY ?? './target/release/kunemi_cloud_sandboxes'
const cli = process.env.KUNEMI_CLI_BINARY ?? './target/release/kunemi'
const web = process.env.APP_WEB_DIR ?? 'apps/web/dist/client'
const port = Number(process.env.RELEASE_TEST_PORT ?? 3101)
const origin = `http://127.0.0.1:${port}`
const maxBinary = 15 * 1024 * 1024
const maxJavaScript = 160 * 1024
const maxTerminalJavaScript = 100 * 1024
const maxLauncherJavaScript = 60 * 1024
const maxStartupMs = 10_000
const maxP95Ms = 100

assert(process.env.DATABASE_URL, 'Set DATABASE_URL to a disposable PostgreSQL demo database')
const binaryBytes = (await stat(binary)).size
assert(binaryBytes <= maxBinary, `Release binary: ${binaryBytes} bytes exceeds ${maxBinary}`)
const cliBytes = (await stat(cli)).size
assert(cliBytes <= maxBinary, `CLI binary: ${cliBytes} bytes exceeds ${maxBinary}`)

const assets = (await readdir(`${web}/assets`)).filter((name) => name.endsWith('.js'))
assert(assets.length > 0, 'Frontend build is missing JavaScript')
const chunks = await Promise.all(
  assets.map(async (name) => ({
    feature: name.startsWith('browser-terminal-')
      ? 'terminal'
      : /^(sandbox-launcher|sheet-presentation)-/.test(name)
        ? 'launcher'
        : 'dashboard',
    bytes: gzipSync(await readFile(`${web}/assets/${name}`)).length,
  })),
)
const bytesFor = (feature) =>
  chunks.filter((chunk) => chunk.feature === feature).reduce((sum, chunk) => sum + chunk.bytes, 0)
const webBytes = bytesFor('dashboard')
const terminalBytes = bytesFor('terminal')
const launcherBytes = bytesFor('launcher')
assert(
  webBytes <= maxJavaScript,
  `Gzipped dashboard JavaScript: ${webBytes} bytes exceeds ${maxJavaScript}`,
)
assert(
  terminalBytes > 0 && terminalBytes <= maxTerminalJavaScript,
  `Expected a separate terminal chunk up to ${maxTerminalJavaScript} gzip bytes, received ${terminalBytes}`,
)

assert(
  launcherBytes > 0 && launcherBytes <= maxLauncherJavaScript,
  `Expected separate launcher chunks up to ${maxLauncherJavaScript} gzip bytes, received ${launcherBytes}`,
)

const started = performance.now()
const child = spawn(binary, [], {
  stdio: 'inherit',
  env: {
    ...process.env,
    APP_MODE: 'demo',
    APP_BIND: `127.0.0.1:${port}`,
    APP_ORIGIN: origin,
    APP_WEB_DIR: web,
    APP_SERVE_WEB: 'true',
  },
})
const closed = once(child, 'close')
closed.catch(() => {})

async function request(path) {
  return fetch(origin + path, { signal: AbortSignal.timeout(1000) })
}

try {
  let healthy = false
  while (performance.now() - started < maxStartupMs && child.exitCode === null) {
    const response = await request('/api/health').catch(() => null)
    if (response?.ok) {
      assert.deepEqual(await response.json(), { status: 'ok' })
      healthy = true
      break
    }
    await response?.body?.cancel()
    await delay(50)
  }
  assert(healthy, 'The release binary failed to become healthy within 10 seconds')
  const startupMs = performance.now() - started
  const homepage = await request('/')
  assert.equal(homepage.status, 200)
  assert.match(await homepage.text(), /<title>Kunemi Cloud<\/title>/)

  async function timedHealthCheck() {
    const began = performance.now()
    const response = await request('/api/health')
    assert.equal(response.status, 200)
    await response.arrayBuffer()
    return performance.now() - began
  }

  for (let i = 0; i < 10; i += 1) await timedHealthCheck()
  const samples = []
  for (let i = 0; i < 100; i += 1) samples.push(await timedHealthCheck())
  samples.sort((a, b) => a - b)
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
  console.log(
    `Server ${binaryBytes} bytes, CLI ${cliBytes} bytes, dashboard ${webBytes} gzip bytes, launcher ${launcherBytes} gzip bytes, terminal ${terminalBytes} gzip bytes`,
  )
  console.log(`Startup ${startupMs.toFixed(1)} ms, database-backed health p95 ${p95.toFixed(1)} ms`)
  assert(startupMs <= maxStartupMs, 'Release startup exceeded the time budget')
  assert(p95 <= maxP95Ms, `Health endpoint p95 exceeded ${maxP95Ms} ms`)
} finally {
  child.kill()
  await closed
}

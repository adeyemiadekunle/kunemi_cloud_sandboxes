import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { promisify } from 'node:util'

const binary = process.env.RELEASE_BINARY ?? './target/release/kunemi_cloud_sandboxes'
const env = {
  ...process.env,
  APP_MODE: 'demo',
  APP_SERVE_WEB: 'false',
  APP_BIND: '127.0.0.1:0',
  APP_ORIGIN: 'http://127.0.0.1:3000',
}

test('API-only release starts and answers health checks with PostgreSQL', async () => {
  assert(env.DATABASE_URL, 'Set DATABASE_URL to a disposable PostgreSQL database')
  const processTimeout = AbortSignal.timeout(10_000)
  const child = spawn(binary, [], {
    env,
    signal: processTimeout,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  // Keep early spawn failures handled until cleanup awaits the process.
  closed.catch(() => {})
  const lines = createInterface({ input: child.stdout })

  try {
    for await (const line of lines) {
      const match = /^Kunemi Cloud Sandboxes listening on (127\.0\.0\.1:\d+)$/.exec(line)
      if (!match) continue

      const origin = `http://${match[1]}`
      const health = await fetch(`${origin}/api/health`, { signal: processTimeout })
      assert.equal(health.status, 200)
      assert.deepEqual(await health.json(), { status: 'ok' })

      const root = await fetch(origin, { signal: processTimeout })
      assert.equal(root.status, 404)
      await root.body?.cancel()
      return
    }

    assert.fail('The release binary exited before it announced an API listener')
  } finally {
    lines.close()
    child.kill()
    await closed
  }
})

test('release exits before listening when DATABASE_URL is missing', async () => {
  const withoutDatabase = { ...env }
  delete withoutDatabase.DATABASE_URL

  await assert.rejects(promisify(execFile)(binary, [], { env: withoutDatabase, timeout: 5_000 }), {
    code: 1,
    stdout: '',
    stderr: /DATABASE_URL is required/,
  })
})

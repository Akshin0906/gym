import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { D1Database, D1PreparedStatement } from '../../lib/cloudAuth'
import { onRequest } from './[[path]]'

let sql: DatabaseSync

function statement(query: string, values: SQLInputValue[] = []): D1PreparedStatement {
  return {
    bind: (...args) => statement(query, args as SQLInputValue[]),
    first: async <T>() => (sql.prepare(query).get(...values) as T | undefined) ?? null,
    all: async <T>() => ({ results: sql.prepare(query).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...values).changes) } }),
  }
}

const db: D1Database = {
  prepare: statement,
  async batch(statements) {
    sql.exec('BEGIN')
    try {
      const result = []
      for (const stmt of statements) result.push({ meta: (await stmt.run()).meta })
      sql.exec('COMMIT')
      return result
    } catch (err) {
      sql.exec('ROLLBACK')
      throw err
    }
  },
}

beforeEach(() => {
  sql = new DatabaseSync(':memory:')
  const migrations = new URL('../../../migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(s => s.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, migrations), 'utf8'))
  }
  sql.exec("INSERT INTO workout_snapshots VALUES ('primary',1,99,'test',4,'{}')")
})
afterEach(() => sql.close())

function send(revision = 0, snapshot = 99, secret = 'test') {
  return onRequest({
    env: { WORKOUT_DB: db, CLOUD_AUTOMATION_SECRET: 'test', ENABLE_LEGACY_DAILY_AUTOMATION: 'true' },
    params: { path: ['memory', 'catch-up'] },
    request: new Request('https://gym.test/api/cloud/memory/catch-up', {
      method: 'PUT',
      headers: { 'X-Cloud-Automation-Secret': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedSnapshotUpdatedAt: snapshot, expectedMemoryRevision: revision,
        state: { paused: false, currentContext: '', windowStartedAt: 30,
          fourMonthStartedAt: 2, sourceSnapshotUpdatedAt: snapshot },
        items: [{ id: 'two_week:2:30', memoryType: 'two_week', periodStartAt: 2,
          periodEndAt: 30, bullets: ['One session.'], sourceWorkoutSessionId: null,
          sourceSessionIds: ['one'], sourceNoteIds: [], sourceSummaryIds: [],
          model: 'training-log-summary-v1', createdAt: 100, updatedAt: 100,
          snapshotUpdatedAt: snapshot }],
      }),
    }),
  })
}

it('checks both input versions and rejects duplicate IDs without advancing either cursor', async () => {
  expect((await send(0, 99, 'other')).status).toBe(401)
  expect((await send(0, 98)).status).toBe(409)
  expect((await send(1)).status).toBe(409)
  expect(sql.prepare('SELECT * FROM codex_memory_state').get()).toBeUndefined()
  const accepted = await send()
  expect(accepted.status).toBe(200)
  expect(await accepted.json()).toMatchObject({
    revision: 1, state: { windowStartedAt: 30 }, items: [{ id: 'two_week:2:30' }],
  })
  expect((await send()).status).toBe(409)
  expect((await send(1)).status).toBe(409)
  expect(sql.prepare('SELECT revision FROM codex_publish_revision').get()).toMatchObject({ revision: 1 })
  expect(sql.prepare('SELECT count(*) n FROM daily_briefings').get()).toMatchObject({ n: 0 })
})

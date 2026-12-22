import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { D1Database, D1PreparedStatement } from '../../lib/cloudAuth'
import { onRequest } from './[[path]]'

const migrations = new URL('../../../migrations/', import.meta.url)
const baseline = { schemaVersion: 4, data: { workoutSessions: [{ id: 'cloud-only' }], chatActionReceipts: [] } }
const token = 'synthetic-session'
let sql: DatabaseSync
let beforeFinalCheck: (() => void) | undefined

function statement(query: string, values: SQLInputValue[] = []): D1PreparedStatement {
  return {
    bind: (...bindings) => statement(query, bindings as SQLInputValue[]),
    first: async <T>() => (sql.prepare(query).get(...values) as T | undefined) ?? null,
    all: async <T>() => {
      if (query.includes('WITH safe AS MATERIALIZED')) beforeFinalCheck?.()
      return { results: sql.prepare(query).all(...values) as T[] }
    },
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...values).changes) } }),
  }
}
const db: D1Database = { prepare: statement, batch: async () => { throw new Error('Unexpected batch') } }

function addProposal(id: string, status: string, result: unknown) {
  const insertMessage = sql.prepare(`INSERT INTO codex_chat_messages
    (id, conversation_id, role, text, created_at) VALUES (?, 'primary', ?, 'test', 1)`)
  insertMessage.run('user-' + id, 'user')
  insertMessage.run('assistant-' + id, 'assistant')
  sql.prepare(`INSERT INTO codex_chat_jobs
    (id,conversation_id,user_message_id,assistant_message_id,context_id,reasoning_effort,status,available_at,created_at,updated_at)
    VALUES (?, 'primary', ?, ?, 'context', 'high', 'completed', 1, 1, 1)`)
    .run('job-' + id, 'user-' + id, 'assistant-' + id)
  sql.prepare(`INSERT INTO codex_chat_action_proposals
    (id,conversation_id,job_id,assistant_message_id,status,action_plan_json,result_json,created_at,updated_at)
    VALUES (?, 'primary', ?, ?, ?, '{}', ?, 1, 1)`)
    .run(id, 'job-' + id, 'assistant-' + id, status, result === null ? null : JSON.stringify(result))
}

function reservation(ownerSessionId = 'mine') {
  return { _kind: 'coach_apply_reservation_v1', ownerSessionId, reservedAt: 1 }
}

function recover(proposalIds: string[], snapshotUpdatedAt = 20, cookie = token) {
  return onRequest({
    request: new Request('https://workout.test/api/chat/proposals/recover-unpublished', {
      method: 'POST', headers: { cookie: 'gym_cloud_session=' + cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ proposalIds, snapshotUpdatedAt }),
    }),
    env: { WORKOUT_DB: db }, params: { path: 'proposals/recover-unpublished' },
  })
}

function proposal(id: string) {
  return sql.prepare('SELECT status, result_json, updated_at FROM codex_chat_action_proposals WHERE id = ?').get(id)
}

describe('recovering unpublished Coach changes', () => {
  beforeEach(() => {
    beforeFinalCheck = undefined
    sql = new DatabaseSync(':memory:')
    for (const name of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      sql.exec(readFileSync(new URL(name, migrations), 'utf8'))
    }
    const now = Date.now()
    sql.prepare('INSERT INTO cloud_auth_sessions VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)')
      .run('mine', createHash('sha256').update(token).digest('hex'), 'Temporary', now, now, now + 60_000)
    sql.prepare("INSERT INTO workout_snapshots VALUES ('primary', 1, 20, 'phone', 4, ?)").run(JSON.stringify(baseline))
    sql.exec("INSERT INTO codex_chat_conversations VALUES ('primary', 1, 1, NULL)")
    sql.exec("INSERT INTO codex_chat_contexts VALUES ('context', 'primary', 'test', '{}', 1)")
    addProposal('owned', 'proposed', reservation())
  })
  afterEach(() => sql.close())

  it('releases every owned reservation once, leaves other statuses alone and preserves the cloud workout', async () => {
    addProposal('another', 'proposed', reservation())
    addProposal('unreserved', 'proposed', null)
    addProposal('dismissed', 'dismissed', null)
    addProposal('failed', 'failed', { error: 'Earlier failure' })
    const ids = ['owned', 'another', 'unreserved', 'dismissed', 'failed', 'missing']
    const untouched = ids.slice(2).map(proposal)
    const response = await recover(ids)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ recovered: true })
    const committed = ids.slice(0, 2).map(proposal)
    for (const row of committed) {
      expect(row?.status).toBe('failed')
      expect(JSON.parse(String(row?.result_json))._kind).toBe('coach_unpublished_recovery_v1')
    }
    expect(ids.slice(2).map(proposal)).toEqual(untouched)
    expect((await recover(ids)).status).toBe(200)
    expect(ids.slice(0, 2).map(proposal)).toEqual(committed)
    expect(sql.prepare('SELECT updated_at, payload_json FROM workout_snapshots').get())
      .toEqual({ updated_at: 20, payload_json: JSON.stringify(baseline) })
  })

  it.each([
    ['foreign', 'proposed', reservation('other'), 'proposal_reserved'],
    ['invalid', 'proposed', { other: true }, 'proposal_state_invalid'],
    ['applied', 'applied', {}, 'proposal_already_applied'],
  ] as const)('preserves the batch when the %s proposal is unsafe', async (id, status, result, code) => {
    addProposal(id, status, result)
    const response = await recover(['owned', id])
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: code })
    expect(proposal('owned')?.status).toBe('proposed')
  })

  it('keeps an existing receipt even if its proof differs from the local receipt', async () => {
    sql.prepare('UPDATE workout_snapshots SET payload_json = ?')
      .run(JSON.stringify({ data: { chatActionReceipts: [{ proposalId: 'owned', resultJson: 'different' }] } }))
    const response = await recover(['owned'])
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: 'coach_receipt_already_published' })
    expect(proposal('owned')?.status).toBe('proposed')
  })

  it.each(['snapshot', 'reservation', 'new reservation', 'session'] as const)(
    'closes the check/write race when the %s changes', async (change) => {
      addProposal('unreserved', 'proposed', null)
      beforeFinalCheck = () => {
        if (change === 'snapshot') sql.exec('UPDATE workout_snapshots SET updated_at = 21')
        if (change === 'session') sql.exec("UPDATE cloud_auth_sessions SET revoked_at = 2 WHERE id = 'mine'")
        if (change === 'reservation' || change === 'new reservation') {
          sql.prepare('UPDATE codex_chat_action_proposals SET result_json = ? WHERE id = ?')
            .run(JSON.stringify(reservation('other')), change === 'reservation' ? 'owned' : 'unreserved')
        }
      }
      const response = await recover(['owned', 'unreserved'])
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: 'coach_recovery_changed' })
      expect(proposal('owned')?.status).toBe('proposed')
    })

  it.each(['reservation', 'session'] as const)(
    'rechecks a no-op recovery when the %s changes', async (change) => {
      addProposal('unreserved', 'proposed', null)
      beforeFinalCheck = () => {
        if (change === 'reservation') {
          sql.prepare('UPDATE codex_chat_action_proposals SET result_json = ? WHERE id = ?')
            .run(JSON.stringify(reservation('other')), 'unreserved')
        } else {
          sql.exec("UPDATE cloud_auth_sessions SET revoked_at = 2 WHERE id = 'mine'")
        }
      }
      const response = await recover(['unreserved', 'missing'])
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: 'coach_recovery_changed' })
      expect(proposal('unreserved')?.status).toBe('proposed')
    })

  it('rejects stale versions, invalid ids and unpaired callers', async () => {
    expect((await recover(['owned'], 19)).status).toBe(409)
    expect((await recover(['owned', 'owned'])).status).toBe(400)
    expect((await recover([])).status).toBe(400)
    expect((await recover(['owned'], 20, 'unpaired')).status).toBe(401)
    expect(proposal('owned')?.status).toBe('proposed')
  })
})

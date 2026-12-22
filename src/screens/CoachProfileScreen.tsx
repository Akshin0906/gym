import { useCallback, useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { NotebookPen, Pencil, Plus, SlidersHorizontal, Trash2, UserRound } from 'lucide-react'
import { ErrorAlert, LoadFailure, Toast, type ToastNotice } from '../components/Feedback'
import { Header } from '../components/Header'
import { db } from '../db/schema'
import type { AiMemorySettings, AiNote } from '../db/types'
import {
  AI_MEMORY_SETTINGS_ID, COACH_NOTE_LIMIT, addAiNote, deleteAiNote, listAiNotesDesc, pauseAiMemory,
  restoreAiNote, resumeAiMemory, saveAthleteProfile, updateAiNote,
} from '../db/repositories/aiMemory'
import { PROFILE_FIELD_LIMIT, profileFields, type AthleteProfile } from '../lib/athleteProfile'
import { WEEK_GOAL } from '../lib/trainingProgress'
import { useUnsavedChangesWarning } from '../lib/useUnsavedChangesWarning'

const fields = [
  ...profileFields,
  { key: 'additionalDetails', label: 'Other details', hint: 'Anything else Coach should know' },
] as const
type Details = AthleteProfile & { additionalDetails?: string }
type Editor =
  | { type: 'profile'; initial: Details; draft: Details }
  | { type: 'note'; note?: AiNote; body: string }

const icon = 'grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
const action = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1 font-semibold text-sm text-[var(--color-accent)] disabled:opacity-40'
const hint = 'text-sm leading-relaxed text-[var(--color-fg-dim)]'

export function CoachProfileScreen() {
  const [data, setData] = useState<{ settings?: AiMemorySettings; notes: AiNote[] }>()
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [editOnLoad, setEditOnLoad] = useState(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('profile') === 'edit')
  const [editor, setEditor] = useState<Editor>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<(ToastNotice & { deleted?: AiNote }) | null>(null)
  const dismiss = useCallback(() => setToast(null), [])
  const dirty = editor?.type === 'profile'
    ? fields.some(({ key }) => (editor.draft[key] ?? '').trim() !== (editor.initial[key] ?? '').trim())
    : editor?.type === 'note' && editor.body.trim() !== (editor.note?.body ?? '').trim()
  useUnsavedChangesWarning(dirty)

  useEffect(() => {
    const subscription = liveQuery(async () => ({
      settings: await db.aiMemorySettings.get(AI_MEMORY_SETTINGS_ID),
      notes: await listAiNotesDesc(),
    })).subscribe({
      next: value => {
        setData(value)
        if (editOnLoad) {
          const initial = detailsFor(value.settings)
          setEditor({ type: 'profile', initial, draft: initial })
          setEditOnLoad(false)
        }
      },
      error: () => setFailed(true),
    })
    return () => subscription.unsubscribe()
  }, [attempt, editOnLoad])

  async function save(write: () => Promise<unknown>, message: string, deleted?: AiNote) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await write()
      setEditor(undefined)
      setToast({ id: Date.now(), message, deleted })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const header = <Header title="Coach Profile" back />
  if (failed) return <>{header}<LoadFailure message="Couldn’t load Coach Profile." onRetry={() => {
    setFailed(false)
    setAttempt(n => n + 1)
  }} /></>
  if (!data) return <>{header}<p role="status" className="p-5 text-center">Loading…</p></>

  const { settings, notes } = data
  const paused = settings?.paused ?? false
  const details = detailsFor(settings)
  const filled = fields.filter(({ key }) => details[key]?.trim())
  const locked = busy || !!editor
  const deleted = toast?.deleted
  const buttons = (label: string, disabled = false) => (
    <div className="flex gap-2">
      <button type="button" className="btn-secondary" disabled={busy}
        onClick={() => { setEditor(undefined); setError(undefined) }}>Cancel</button>
      <button className="btn-primary flex-1" disabled={busy || !dirty || disabled}>{label}</button>
    </div>
  )
  const noteForm = editor?.type === 'note' && (
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault()
      const { note, body } = editor
      void save(() => note ? updateAiNote(note.id, body) : addAiNote(body), 'Note saved')
    }}>
      <textarea className="field block w-full resize-y" aria-label="Coach note" rows={3}
        placeholder="What should Coach remember?" autoFocus required disabled={busy}
        value={editor.body} onChange={event => setEditor({ ...editor, body: event.target.value })} />
      {buttons('Save note', !editor.body.trim() || (!editor.note && paused))}
    </form>
  )

  return (
    <>
      {header}
      <div className="mx-auto max-w-md space-y-4 px-4 py-5">
        {error && <ErrorAlert message={error} />}
        <section className="card space-y-4 p-4">
          <div className="flex items-center gap-3">
            <span className={icon}><UserRound size={21} /></span>
            <div className="flex-1">
              <h2 className="font-semibold">Athlete profile</h2>
              <p className="text-xs mt-0.5 text-[var(--color-fg-dim)]">{WEEK_GOAL} workouts per week</p>
            </div>
            {editor?.type !== 'profile' && (
              <button type="button" aria-label="Edit athlete profile" className={action} disabled={locked}
                onClick={() => setEditor({ type: 'profile', initial: details, draft: details })}>
                <Pencil size={15} /> Edit
              </button>
            )}
          </div>
          {editor?.type === 'profile' ? (
            <form className="space-y-3" onSubmit={event => {
              event.preventDefault()
              const { additionalDetails, ...profile } = editor.draft
              void save(() => saveAthleteProfile(profile, additionalDetails ?? ''), 'Profile saved')
            }}>
              {fields.map(({ key, label, hint }) => (
                <label key={key} className="block text-xs font-semibold text-[var(--color-fg-dim)]">
                  {label}
                  <textarea rows={1} placeholder={hint} disabled={busy}
                    maxLength={key === 'additionalDetails' ? undefined : PROFILE_FIELD_LIMIT}
                    value={editor.draft[key] ?? ''}
                    onChange={e => setEditor({ ...editor, draft: { ...editor.draft, [key]: e.target.value } })}
                    className="field mt-1 block field-sizing-content max-h-36 resize-y font-normal text-[var(--color-fg)] focus:min-h-16" />
                </label>
              ))}
              {buttons('Save profile')}
            </form>
          ) : filled.length ? (
            <dl className="space-y-3">
              {filled.map(({ key, label }) => (
                <div key={key}>
                  <dt className="text-xs text-[var(--color-fg-dim)]">{label}</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-sm">{details[key]}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className={hint}>Tell Coach about your goals, schedule, equipment and any movements to avoid.</p>
          )}
        </section>
        <section className="card p-4">
          <div className="flex items-center gap-3">
            <span className={icon}><NotebookPen size={20} /></span>
            <h2 className="flex-1 font-semibold">Saved notes</h2>
            {!paused && <button type="button" className={action} disabled={locked} aria-label="Add note"
              onClick={() => setEditor({ type: 'note', body: '' })}><Plus size={18} /> Add</button>}
          </div>
          {editor?.type === 'note' && !editor.note && <div className="mt-3">{noteForm}</div>}
          {!notes.length && editor?.type !== 'note' && (
            <p className={hint + ' mt-3'}>{paused ? 'Memory is off. Turn it on to add notes.' :
              'Save specific reminders for Coach, like “Use dumbbells when the racks are busy.”'}</p>
          )}
          {!paused && notes.length > COACH_NOTE_LIMIT && (
            <p className={hint + ' mt-3'}>Coach uses the {COACH_NOTE_LIMIT} most recently updated notes.</p>
          )}
          {notes.map(note => (
            <article key={note.id} className="mt-3 border-t border-[var(--color-border)] pt-3">
              {editor?.type === 'note' && editor.note?.id === note.id ? noteForm : (
                <>
                  <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{note.body}</p>
                  <div className="flex items-center text-[var(--color-fg-dim)]">
                    <span className="mr-auto text-xs">
                      {new Date(note.updatedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
                    </span>
                    <button type="button" aria-label="Edit note" disabled={locked} className="grid size-11 place-items-center"
                      onClick={() => setEditor({ type: 'note', body: note.body, note })}><Pencil size={16} /></button>
                    <button type="button" aria-label="Delete note" disabled={locked} className="grid size-11 place-items-center"
                      onClick={() => {
                        if (window.confirm('Delete this Coach note?')) void save(() => deleteAiNote(note.id), 'Note deleted', note)
                      }}><Trash2 size={16} /></button>
                  </div>
                </>
              )}
            </article>
          ))}
        </section>
        <section className="card space-y-3 p-4">
          <div className="flex items-center gap-3">
            <span className={icon}><SlidersHorizontal size={20} /></span>
            <h2 className="flex-1 font-semibold">Memory settings</h2>
            <button type="button" role="switch" aria-checked={!paused} aria-label="Use profile and notes"
              disabled={locked} className="group flex h-11 items-center disabled:opacity-50"
              onClick={() => void save(paused ? resumeAiMemory : pauseAiMemory, paused ? 'Memory on' : 'Memory off')}>
              <span className="w-12 rounded-full p-1 bg-[var(--color-fg-faint)] group-aria-checked:bg-[var(--color-accent)]">
                <span className="block size-5 rounded-full bg-white shadow-sm transition-transform group-aria-checked:translate-x-5" />
              </span>
            </button>
          </div>
          <p className={hint}>{paused
            ? 'Memory is off. Your profile and notes stay saved but won’t be sent with new messages.'
            : 'Coach uses your profile and recent notes when you send a message.'}
            {' '}Coach can always see your workout log and the current conversation.</p>
        </section>
      </div>
      <Toast notice={toast} onDismiss={dismiss} durationMs={deleted ? 6000 : 2600}
        action={deleted && !locked ? { label: 'Undo', onClick: () => void save(() => restoreAiNote(deleted), 'Note restored') } : undefined} />
    </>
  )
}

function detailsFor(settings?: AiMemorySettings): Details {
  return { ...settings?.athleteProfile, additionalDetails: settings?.currentContext ?? '' }
}

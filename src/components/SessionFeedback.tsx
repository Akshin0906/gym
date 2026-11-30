import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import type {
  PostWorkoutFeedbackV2,
  SessionPainImpact,
  SessionRpe,
  SliderValue,
} from '../db/types'
import { ErrorAlert } from './Feedback'

const PERFORMANCE_OPTIONS: ReadonlyArray<{
  value: SliderValue
  label: string
}> = [
  { value: 1, label: 'Far below' },
  { value: 2, label: 'Below' },
  { value: 3, label: 'As expected' },
  { value: 4, label: 'Above' },
  { value: 5, label: 'Far above' },
]

const SESSION_RPE_OPTIONS: ReadonlyArray<{
  value: SessionRpe
  label?: string
}> = [
  { value: 0, label: 'Rest' },
  { value: 1, label: 'Very, very easy' },
  { value: 2, label: 'Easy' },
  { value: 3, label: 'Moderate' },
  { value: 4, label: 'Somewhat hard' },
  { value: 5, label: 'Hard' },
  { value: 6 },
  { value: 7, label: 'Very hard' },
  { value: 8 },
  { value: 9, label: 'Near maximal' },
  { value: 10, label: 'Maximal' },
]

type PainFollowUp = Exclude<SessionPainImpact, 'none'>

const PAIN_FOLLOW_UP_OPTIONS: ReadonlyArray<{
  value: PainFollowUp
  label: string
}> = [
  { value: 'present_no_effect', label: 'Finished normally' },
  { value: 'modified', label: 'Reduced or modified it' },
  { value: 'stopped', label: 'Stopped an exercise or the workout' },
]

interface Props {
  // Prefills the answers when an already-saved check-in is being edited.
  initialAnswers?: PostWorkoutFeedbackV2 | null
  onSave: (answers: PostWorkoutFeedbackV2) => Promise<void>
  onSkip: () => void
}

export function SessionFeedback({ initialAnswers, onSave, onSkip }: Props) {
  const [performance, setPerformance] = useState<SliderValue | null>(
    initialAnswers?.performance ?? null,
  )
  const [sessionRpe, setSessionRpe] = useState<SessionRpe | null>(
    initialAnswers?.sessionRpe ?? null,
  )
  const [hadPain, setHadPain] = useState<boolean | null>(
    initialAnswers ? initialAnswers.painImpact !== 'none' : null,
  )
  const [painFollowUp, setPainFollowUp] = useState<PainFollowUp | null>(
    initialAnswers && initialAnswers.painImpact !== 'none'
      ? initialAnswers.painImpact
      : null,
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const painImpact: SessionPainImpact | null =
    hadPain === false ? 'none' : hadPain === true ? painFollowUp : null
  const complete =
    performance !== null && sessionRpe !== null && painImpact !== null

  async function handleSave() {
    if (performance === null || sessionRpe === null || painImpact === null) {
      return
    }
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave({ version: 2, performance, sessionRpe, painImpact })
    } catch {
      setError(
        'Your workout is saved, but the check-in was not. Try again or skip it.',
      )
      setSaving(false)
    }
  }

  const selectedRpe = SESSION_RPE_OPTIONS.find(
    (option) => option.value === sessionRpe,
  )

  return (
    <div className="space-y-4">
      <section className="card p-4 space-y-5" aria-labelledby="checkin-title">
        <div className="flex items-baseline justify-between gap-3">
          <h2
            id="checkin-title"
            className="text-[11px] font-bold uppercase tracking-widest text-[var(--color-fg-faint)]"
          >
            Quick check-in
          </h2>
          <span className="text-xs text-[var(--color-fg-faint)]">
            3 taps · optional
          </span>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold mb-2">
            Performance vs. what you expected
          </legend>
          <div className="grid grid-cols-5 gap-1.5">
            {PERFORMANCE_OPTIONS.map((option) => (
              <RadioChoice
                key={option.value}
                name="session-performance"
                value={String(option.value)}
                checked={performance === option.value}
                disabled={saving}
                onChange={() => {
                  setPerformance(option.value)
                  setError(null)
                }}
                ariaLabel={`${option.value} of 5 — ${option.label}`}
                className="min-h-12 px-0.5 text-[11px] leading-tight"
              >
                {option.label}
              </RadioChoice>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="float-left text-sm font-semibold">
            Overall effort
          </legend>
          <span className="float-right text-xs text-[var(--color-fg-faint)] leading-5">
            whole session, 0–10
          </span>
          <div className="clear-both pt-2 grid grid-cols-6 gap-1.5">
            {SESSION_RPE_OPTIONS.map((option) => (
              <RadioChoice
                key={option.value}
                name="session-rpe"
                value={String(option.value)}
                checked={sessionRpe === option.value}
                disabled={saving}
                onChange={() => {
                  setSessionRpe(option.value)
                  setError(null)
                }}
                ariaLabel={`${option.value} of 10${
                  option.label ? ` — ${option.label}` : ''
                }`}
                className="min-h-11 px-1 text-[15px] nums"
              >
                {option.value}
              </RadioChoice>
            ))}
            <p
              aria-live="polite"
              className="flex items-center justify-center text-center text-[11px] font-semibold leading-tight text-[var(--color-fg)]"
            >
              {selectedRpe
                ? (selectedRpe.label ?? `${selectedRpe.value} of 10`)
                : ''}
            </p>
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold mb-2">
            Pain or a physical problem?
          </legend>
          <div className="grid grid-cols-2 gap-2">
            <RadioChoice
              name="pain-any"
              value="no"
              checked={hadPain === false}
              disabled={saving}
              onChange={() => {
                setHadPain(false)
                setError(null)
              }}
              ariaLabel="No"
              className="min-h-12 px-2 text-[15px]"
            >
              No
            </RadioChoice>
            <RadioChoice
              name="pain-any"
              value="yes"
              checked={hadPain === true}
              disabled={saving}
              onChange={() => {
                setHadPain(true)
                setError(null)
              }}
              ariaLabel="Yes"
              className="min-h-12 px-2 text-[15px]"
            >
              Yes
            </RadioChoice>
          </div>
        </fieldset>

        {hadPain === true && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold mb-1">
              How did it affect the workout?
            </legend>
            <p className="text-xs text-[var(--color-fg-faint)]">
              Don’t count normal effort or muscle burn.
            </p>
            <div className="grid grid-cols-1 gap-2">
              {PAIN_FOLLOW_UP_OPTIONS.map((option) => (
                <RadioChoice
                  key={option.value}
                  name="pain-impact"
                  value={option.value}
                  checked={painFollowUp === option.value}
                  disabled={saving}
                  onChange={() => {
                    setPainFollowUp(option.value)
                    setError(null)
                  }}
                  ariaLabel={option.label}
                  className="min-h-11 px-3 text-sm"
                >
                  {option.label}
                </RadioChoice>
              ))}
            </div>
          </fieldset>
        )}
      </section>

      {error && <ErrorAlert message={error} />}

      <div className="space-y-2">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!complete || saving}
          className="btn-primary w-full"
        >
          {saving ? 'Saving…' : 'Save and see summary'}
          {!saving && <ArrowRight size={18} aria-hidden />}
        </button>
        <button
          type="button"
          onClick={onSkip}
          disabled={saving}
          className="btn-ghost w-full justify-center text-sm"
        >
          Skip to summary
        </button>
      </div>
    </div>
  )
}

function RadioChoice({
  name,
  value,
  checked,
  disabled,
  onChange,
  ariaLabel,
  className,
  children,
}: {
  name: string
  value: string
  checked: boolean
  disabled: boolean
  onChange: () => void
  ariaLabel: string
  className: string
  children: string | number
}) {
  return (
    <label className="min-w-0 cursor-pointer">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-label={ariaLabel}
        className="peer sr-only"
      />
      <span
        className={`flex h-full items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-center text-[var(--color-fg-dim)] transition-colors peer-checked:border-[var(--color-accent)] peer-checked:bg-[var(--color-accent-soft)] peer-checked:font-semibold peer-checked:text-[var(--color-fg)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-accent)] peer-disabled:cursor-wait peer-disabled:opacity-60 ${className}`}
      >
        {children}
      </span>
    </label>
  )
}

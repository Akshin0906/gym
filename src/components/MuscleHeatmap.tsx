import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { MUSCLE_LABEL } from '../lib/muscles'
import type { MuscleGroup } from '../db/types'
import type { MuscleActivity } from '../lib/trainingProgress'
import { Anatomy } from './Anatomy'
import '../progress.css'

export function MuscleHeatmap({ muscles }: { muscles: MuscleActivity }) {
  const [selected, select] = useState<MuscleGroup>()
  const [list, setList] = useState(false)
  const focus = muscles.find((m) => m.id === selected) ?? muscles[0]

  function shift(delta: number) {
    const next = (muscles.indexOf(focus) + delta + muscles.length) % muscles.length
    select(muscles[next].id)
  }

  return (
    <section aria-labelledby="heatmap-title">
      <div className="heatmap-title">
        <h2 id="heatmap-title">Muscle heatmap</h2>
        <button type="button" onClick={() => setList(!list)}>
          {list ? 'Show map' : 'All muscles'} <ChevronRight size={15} />
        </button>
      </div>
      <div className="card muscle-map">
        {list ? (
          <div className="heatmap-list">
            {muscles.map(({ id, count, level }) => (
              <button key={id} type="button" aria-pressed={id === focus.id} onClick={() => select(id)}>
                <i className="progress-tone" data-level={level} />
                {MUSCLE_LABEL[id]} <b>{count}</b>
              </button>
            ))}
          </div>
        ) : (
          <>
            <div className="heatmap-body">
              {[false, true].map((rear) => (
                <div key={String(rear)}>
                  <Anatomy rear={rear} selected={focus.id} onPick={select} muscles={muscles} />
                  {rear ? 'Back' : 'Front'}
                </div>
              ))}
            </div>
            <div className="heatmap-key">
              {['0', '1–3', '4–6', '7–9', '10+'].map((value, i) => (
                <span key={value}>
                  <i className="progress-tone" data-level={i} />
                  {value}
                </span>
              ))}
              <span>sets</span>
            </div>
          </>
        )}
        <div className="heatmap-selection">
          <button type="button" aria-label="Previous muscle" onClick={() => shift(-1)}>
            <ChevronLeft size={18} />
          </button>
          <h3 aria-live="polite">
            {MUSCLE_LABEL[focus.id]} ·{' '}
            <span>
              {focus.count} direct set{focus.count === 1 ? '' : 's'}
            </span>
          </h3>
          <button type="button" aria-label="Next muscle" onClick={() => shift(1)}>
            <ChevronRight size={18} />
          </button>
        </div>
        {!focus.lifts.length && (
          <p className="heatmap-note">No direct sets for this muscle in the selected week.</p>
        )}
        {focus.lifts.map(([name, count]) => (
          <div className="heatmap-lift" key={name}>
            <span>{name}</span>
            <b>{count}</b>
          </div>
        ))}
      </div>
      <p className="heatmap-note">Select a muscle to see which exercises trained it directly.</p>
    </section>
  )
}

import type { ReactNode } from 'react'

export type SetupStep = 1 | 2 | 3

const STEPS: Record<SetupStep, string> = {
  1: 'Admin account',
  2: 'Add trainers and trainees',
  3: 'Run the first lesson',
}

// A new host's three steps: on the set-up page, then on People until the
// first lesson has run. Done steps get a tick, the current one is filled,
// and the current one can carry its button.
function SetupSteps({ action, current }: { action?: ReactNode; current: SetupStep }) {
  return (
    <ol aria-label="First steps" className="setup-steps">
      {([1, 2, 3] as const).map((step) => (
        <li
          aria-current={step === current ? 'step' : undefined}
          className={step < current ? 'is-done' : step === current ? 'is-now' : undefined}
          key={step}
        >
          <i aria-hidden="true">{step < current ? '✓' : step}</i>
          <span>
            {STEPS[step]}
            {step < current && <span className="visually-hidden"> (done)</span>}
          </span>
          {step === current && action}
        </li>
      ))}
    </ol>
  )
}

export default SetupSteps

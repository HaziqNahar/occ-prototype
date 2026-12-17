import type { ReactNode } from 'react'
import type { RunOutcomeView } from '../runRecord'
import type { StepTable as StepTableModel } from '../stepTable'
import StepTable from './StepTable'
import '../styles/runRecord.css'

export type RunRecordStep = {
  complete: boolean
  critical?: boolean
  // The step's id and train, and where it is done: a lesson with several
  // trains shows its steps as a table (stepTable.ts).
  id?: string
  key: string
  label: string
  monitor?: string
  place?: string
  trainId?: string
}

export type RunRecordAction = {
  key: string
  refused: boolean
  result: string
  text: string
  time: string
  who: string
}

export type RunRecordPoint = { text: string; tone: 'bad' | 'info' | 'warn' }

type RunRecordProps = {
  actions: RunRecordAction[]
  discuss: RunRecordPoint[]
  discussEmpty: string
  // Steps not done read as missed once the run has ended.
  ended: boolean
  // Date, mode, time, tips, exercise.
  facts: string[]
  // The trainee(s) and the lesson, as the page's main heading or a line.
  heading: ReactNode
  notes: ReactNode
  // A notice above the record (an earlier run's unsaved notes).
  notice?: ReactNode
  outcome: RunOutcomeView
  steps: RunRecordStep[]
  // A lesson with several trains: its steps as one table (stepTable.ts).
  stepTable?: StepTableModel<RunRecordStep>
}

// One run's record, the same on the Report (the run now) and in History (a
// run on record) (R20): who, which lesson and run, the result with its
// reason, then the trainer's notes, what to discuss, and the steps and every
// action folded away.
function RunRecord({ actions, discuss, discussEmpty, ended, facts, heading, notes, notice, outcome, steps, stepTable }: RunRecordProps) {
  const done = steps.filter((step) => step.complete).length
  // The result's reason is said once, at the top.
  const points = discuss.filter((point) => point.text !== outcome.reason)
  // Below a table (the trainer's Review step) a step not done is left blank,
  // as the table's steps not reached are.
  const renderStep = (step: RunRecordStep, inTable = false) => {
    const missed = !step.complete && ended && !inTable

    return (
      <li className={step.complete ? 'is-done' : missed ? 'is-missed' : ''} key={step.key}>
        <i aria-hidden="true">{step.complete ? '✓' : missed ? '✗' : inTable ? '' : '○'}</i>
        <span>{step.label}{step.critical && <b title="Critical SOP step"> ★</b>}</span>
        <small>{step.place}</small>
      </li>
    )
  }

  return (
    <div className="run-record">
      {notice}
      <div className="run-record-grid">
        <section className="run-record-head" aria-label="Run">
          <div className={`report-result ${outcome.tone}`}>
            <span>{outcome.label}</span>
          </div>
          <div className="run-record-id">
            {heading}
            {outcome.reason && <p className={`run-record-reason is-${outcome.tone}`}>{outcome.reason}</p>}
            <ul className="fact-chips">
              {facts.map((fact) => <li key={fact}>{fact}</li>)}
            </ul>
          </div>
        </section>

        {notes}

        <section className="report-discuss" aria-label="To discuss">
          <h3>To discuss</h3>
          {points.length > 0 ? (
            <ul>
              {points.map((point) => <li className={`is-${point.tone}`} key={point.text}>{point.text}</li>)}
            </ul>
          ) : (
            <p className="tc-muted">{discussEmpty}</p>
          )}
        </section>

        <details className="report-fold run-record-fold">
          <summary>Steps · {done} of {steps.length} done</summary>
          {stepTable ? (
            <>
              <StepTable table={stepTable} variant="record" />
              {stepTable.others.length > 0 && (
                <ol className="report-steps">{stepTable.others.map((step) => renderStep(step, true))}</ol>
              )}
            </>
          ) : (
            <ol className="report-steps">{steps.map((step) => renderStep(step))}</ol>
          )}
        </details>

        <details className="report-fold run-record-fold">
          <summary>All actions ({actions.length})</summary>
          <table className="data-table run-record-actions">
            <thead>
              <tr><th>Time</th><th>Who</th><th>Action</th><th>Result</th></tr>
            </thead>
            <tbody>
              {actions.map((action) => (
                <tr className={action.refused ? 'is-refused' : undefined} key={action.key}>
                  <td>{action.time}</td>
                  <td>{action.who}</td>
                  <td>{action.text}</td>
                  <td>{action.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </div>
  )
}

export default RunRecord

import type { StepCellState, StepTable as StepTableModel, StepTableTask } from '../stepTable'
import { getScenarioTaskPlaceTag } from '../iosScenarioRoles'
import '../styles/stepTable.css'

type StepTableProps<T extends StepTableTask> = {
  // The step the trainee is on (the console).
  nowTaskId?: string
  table: StepTableModel<T>
  // console: the Trainer Console's Steps panel; record: the Report and History.
  variant: 'console' | 'record'
}

const marks: Record<StepCellState, string> = { done: '✓', failed: '✗', none: '–', open: '' }

// A lesson's steps as one table: a row per SOP step, a column per lesson
// train (stepTable.ts). The same on the console, the Report and History.
function StepTable<T extends StepTableTask>({ nowTaskId, table, variant }: StepTableProps<T>) {
  return (
    <div className={`step-table-wrap is-${variant}`}>
      <table className="step-table">
        <thead>
          <tr>
            <td />
            {table.trainIds.map((trainId) => <th key={trainId} scope="col">{trainId}</th>)}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => {
            const isNow = Boolean(nowTaskId) && row.cells.some((cell) => cell.task?.id === nowTaskId)

            return (
              <tr className={isNow ? 'is-next' : undefined} key={row.key}>
                <th scope="row">
                  <span>{row.label}{row.critical && <b title="Critical SOP step"> ★</b>}</span>
                  {row.monitor && <small className={variant === 'console' ? 'trainer-console-task-tag' : undefined} title={row.monitor}>{getScenarioTaskPlaceTag(row.monitor)}</small>}
                </th>
                {row.cells.map((cell, index) => {
                  const now = Boolean(nowTaskId) && cell.task?.id === nowTaskId

                  return (
                    <td className={`is-${cell.state}${now ? ' is-now' : ''}`} key={table.trainIds[index]}>
                      {now ? <small className="tc-now-label">Now</small> : marks[cell.state]}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export default StepTable

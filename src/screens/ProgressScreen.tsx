import { useEffect, useState } from 'react'
import type { PublicUser } from '../accounts'
import AppShell from '../components/AppShell'
import ResultPill from '../components/ResultPill'
import EmptyState from '../components/EmptyState'
import PrintHeader from '../components/PrintHeader'
import SelectField from '../components/SelectField'
import { SkeletonBlock } from '../components/Skeleton'
import { useDocumentTitle } from '../components/useDocumentTitle'
import { exerciseApi } from '../exerciseClient'
import type { TraineeAccount } from '../exerciseClient'
import type { TraineeProgress } from '../history'
import { downloadCsv, formatRunTime, historyApi } from '../historyClient'
import { exportFileName, progressToCsv } from '../historyExport'
import type { AppRoute } from '../types'

type ProgressScreenProps = {
  onNavigate: (route: AppRoute, search?: string) => void
  onSignOut?: () => void
  user: PublicUser
}

// One trainee's record: totals, how many runs of each scenario passed, and
// recent runs. Counts, never a rate or score (M8). Trainees see their own;
// trainers choose.
function ProgressScreen({ onNavigate, onSignOut, user }: ProgressScreenProps) {
  const isTrainer = user.role === 'trainer'
  const [traineeId, setTraineeId] = useState(() => (
    isTrainer ? new URLSearchParams(window.location.search).get('trainee') ?? '' : user.id
  ))
  const [trainees, setTrainees] = useState<TraineeAccount[]>([])
  // The trainee list: loading, loaded, or not loaded with a retry (OCC-17).
  const [traineeList, setTraineeList] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const [traineesAttempt, setTraineesAttempt] = useState(0)
  const [progress, setProgress] = useState<TraineeProgress | null>(null)
  // A failed progress request, kept with the trainee it was for.
  const [failedFor, setFailedFor] = useState<string | null>(null)
  const [progressAttempt, setProgressAttempt] = useState(0)
  // The chosen trainee stays chosen while the list reloads.
  const chosenId = traineeId || (isTrainer ? trainees[0]?.id ?? '' : user.id)

  useEffect(() => {
    if (!isTrainer) {
      return undefined
    }

    let current = true

    void exerciseApi.trainees().then((result) => {
      if (current) {
        setTrainees(result.trainees)
        setTraineeList('loaded')
      }
    }).catch(() => {
      if (current) {
        setTraineeList('failed')
      }
    })

    return () => {
      current = false
    }
  }, [isTrainer, traineesAttempt])

  useEffect(() => {
    if (!chosenId) {
      return undefined
    }

    if (isTrainer) {
      window.history.replaceState(null, '', `/progress?trainee=${encodeURIComponent(chosenId)}`)
    }

    let current = true

    // A slow answer for a trainee chosen before is not shown for this one.
    void historyApi.progress(isTrainer ? chosenId : undefined)
      .then((result) => {
        if (current) {
          setProgress(result.progress)
          setFailedFor(null)
        }
      })
      .catch(() => {
        if (current) {
          setFailedFor(chosenId)
        }
      })

    return () => {
      current = false
    }
  }, [chosenId, isTrainer, progressAttempt])

  const shown = progress?.trainee.id === chosenId ? progress : null
  const progressFailed = Boolean(chosenId) && failedFor === chosenId && !shown
  const retryTrainees = () => {
    setTraineeList('loading')
    setTraineesAttempt((attempt) => attempt + 1)
  }
  const retryProgress = () => {
    setFailedFor(null)
    setProgressAttempt((attempt) => attempt + 1)
  }
  const totals = shown?.totals
  const openRun = (runId: string) => onNavigate(
    '/history',
    `?run=${encodeURIComponent(runId)}${isTrainer ? `&trainee=${encodeURIComponent(chosenId)}` : ''}`,
  )
  const title = isTrainer ? 'Trainee progress' : 'My progress'

  useDocumentTitle(title)

  return (
    <AppShell
      actions={shown && (
        <>
          <button type="button" onClick={() => downloadCsv(exportFileName('occ-progress', shown.trainee.id, new Date().toISOString().slice(0, 10)), progressToCsv(shown))}>
            Export CSV
          </button>
          <button type="button" onClick={() => window.print()}>Print / PDF</button>
        </>
      )}
      active="progress"
      onNavigate={onNavigate}
      onSignOut={onSignOut}
      pageClassName="history-page"
      subtitle={!isTrainer && shown ? shown.trainee.name : undefined}
      title={title}
      user={user}
    >
      <PrintHeader />

      {isTrainer && traineeList === 'failed' && (
        <p className="trainer-console-notice is-warning" role="alert">
          Trainee list not loaded.{' '}
          <button type="button" onClick={retryTrainees}>Try again</button>
        </p>
      )}
      {progressFailed && (
        <p className="trainer-console-notice is-warning" role="alert">
          Progress not loaded.{' '}
          <button type="button" onClick={retryProgress}>Try again</button>
        </p>
      )}

      {isTrainer && traineeList === 'loaded' && trainees.length === 0 ? (
        <section className="trainer-console-panel">
          <EmptyState
            action={user.admin && <button type="button" onClick={() => onNavigate('/admin')}>Go to People</button>}
            icon="people"
            text="Add trainee accounts on the People page; their progress shows here."
            title="No trainees yet"
          />
        </section>
      ) : isTrainer && traineeList !== 'failed' && (
        <div className="table-filters">
          <SelectField
            ariaLabel="Trainee"
            value={chosenId}
            options={trainees.map((trainee) => ({ label: trainee.name, value: trainee.id }))}
            onChange={setTraineeId}
          />
        </div>
      )}

      {((chosenId && !shown && !progressFailed) || (isTrainer && !chosenId && traineeList === 'loading')) && (
        <>
          <div className="stat-tiles">
            {[0, 1, 2, 3].map((index) => <SkeletonBlock height={82} key={index} />)}
          </div>
          <SkeletonBlock height={240} />
        </>
      )}

      {shown && totals && (
        <>
          <section aria-label="Totals">
            <span className="visually-hidden">{shown.trainee.name}</span>
            <dl className="stat-tiles">
              <div><dt>Runs</dt><dd>{totals.runs}</dd></div>
              <div><dt>Completed</dt><dd>{totals.completed}</dd></div>
              <div>
                <dt>Passed</dt>
                <dd>{totals.passed}{totals.completed > 0 && <small> of {totals.completed}</small>}</dd>
              </div>
              <div><dt>Failed</dt><dd>{totals.failed}</dd></div>
            </dl>
          </section>

          <div className="progress-grid">
            <section className="trainer-console-panel" aria-labelledby="progress-scenarios-heading">
              <h2 id="progress-scenarios-heading">By scenario</h2>
              {shown.byScenario.length === 0 ? (
                <EmptyState icon="chart" text="Results appear here once a run has ended." title="No completed runs yet" />
              ) : (
                <table className="data-table">
                  <thead>
                    <tr><th>Scenario</th><th>Passed</th><th>Latest</th></tr>
                  </thead>
                  <tbody>
                    {shown.byScenario.map((scenario) => (
                      <tr key={scenario.scenarioTitle}>
                        <td>{scenario.scenarioTitle}</td>
                        <td>{scenario.passes} of {scenario.runs}</td>
                        <td title={formatRunTime(scenario.lastRunAt)}><ResultPill result={scenario.lastResult} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="trainer-console-panel" aria-labelledby="progress-runs-heading">
              <h2 id="progress-runs-heading">Recent runs</h2>
              {shown.runs.length === 0 ? (
                <p className="empty-note">No runs yet.</p>
              ) : (
                <ul className="recent-runs">
                  {shown.runs.slice(0, 10).map((run) => (
                    <li key={run.id}>
                      <button type="button" onClick={() => openRun(run.id)}>
                        <span>
                          <strong>{run.scenarioTitle}</strong>
                          <small>{formatRunTime(run.startedAt ?? run.completedAt)}</small>
                        </span>
                        <ResultPill completed={run.completed} result={run.result} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </AppShell>
  )
}

export default ProgressScreen

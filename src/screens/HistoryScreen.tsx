import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PublicUser } from '../accounts'
import AppShell from '../components/AppShell'
import ResultPill from '../components/ResultPill'
import SelectField from '../components/SelectField'
import EmptyState from '../components/EmptyState'
import NotesOnRecord from '../components/NotesOnRecord'
import PrintHeader from '../components/PrintHeader'
import { onRovingKeyDown } from '../components/rovingKeys'
import RunNotes from '../components/RunNotes'
import RunRecord from '../components/RunRecord'
import type { RunRecordStep } from '../components/RunRecord'
import SidePanel from '../components/SidePanel'
import { SkeletonBlock, SkeletonRows } from '../components/Skeleton'
import { useDocumentTitle } from '../components/useDocumentTitle'
import { exerciseApi } from '../exerciseClient'
import type { TraineeAccount } from '../exerciseClient'
import { describeAction, formatClock, getRunTime } from '../history'
import { getScenarioTaskPlaceTag } from '../iosScenarioRoles'
import type { RunDetail, RunSummary } from '../history'
import { downloadCsv, formatRunTime, historyApi } from '../historyClient'
import { exportFileName, runsToCsv, runToCsv } from '../historyExport'
import { discussNotDoneLine, notDoneLine } from '../notDoneLine'
import type { RunNotesRecord } from '../reportNotes'
import { getRunOutcomeView } from '../runRecord'
import { buildRunStepTable } from '../stepTable'
import type { AppRoute } from '../types'

type HistoryScreenProps = {
  onNavigate: (route: AppRoute, search?: string) => void
  onSignOut?: () => void
  user: PublicUser
}

type SortKey = 'date' | 'trainee' | 'scenario' | 'result'
type ResultFilter = 'all' | 'PASS' | 'FAIL' | 'STOPPED'

const ALL_TRAINEES = ''

const resultFilters: Array<{ label: string; value: ResultFilter }> = [
  { label: 'All', value: 'all' },
  { label: 'Pass', value: 'PASS' },
  { label: 'Fail', value: 'FAIL' },
  { label: 'Stopped', value: 'STOPPED' },
]

function traineeNames(run: RunSummary) {
  return run.trainees.map((trainee) => trainee.name).join(', ')
}

function modeLabel(mode?: string) {
  return mode ? mode.charAt(0) + mode.slice(1).toLowerCase() : '—'
}

function matchesResult(run: RunSummary, filter: ResultFilter) {
  return filter === 'all' || run.result === filter
}

function sortRuns(runs: RunSummary[], key: SortKey, ascending: boolean) {
  const value = (run: RunSummary) => (
    key === 'date' ? getRunTime(run)
      : key === 'trainee' ? traineeNames(run).toLowerCase()
        : key === 'scenario' ? run.scenarioTitle.toLowerCase()
          : run.result
  )

  return [...runs].sort((left, right) => (ascending ? 1 : -1) * value(left).localeCompare(value(right)))
}

// When, how and how it went, as short facts.
function summaryFacts(run: RunDetail) {
  const hints = run.mode === 'PRACTICE' && run.aidsUsed ? run.aidsUsed.showMe + run.aidsUsed.locate : undefined

  return [
    formatRunTime(run.startedAt ?? run.completedAt),
    run.mode ? modeLabel(run.mode) : '',
    run.durationLabel ?? '',
    hints === undefined ? '' : `${hints} ${hints === 1 ? 'tip' : 'tips'}`,
    run.exercise ? `Exercise ${run.exercise}` : '',
  ].filter(Boolean)
}

// The trainee's refused actions, each once with how often.
// Older reports have no list; their action log's trainee refusals stand in.
function traineeRefusalTexts(run: RunDetail) {
  return run.refusals ?? run.actions
    .filter((action) => action.accepted === false && action.actorRole !== 'trainer')
    .map((action) => action.detail ?? describeAction(action.actionType))
}

function traineeRefusals(run: RunDetail) {
  const texts = traineeRefusalTexts(run)
  const counts = new Map<string, number>()

  texts.forEach((text) => counts.set(text, (counts.get(text) ?? 0) + 1))

  return [...counts].map(([text, count]) => (count > 1 ? `${text} (×${count})` : text))
}

// Steps not done, the trainer's Review step left out.
function missedLine(run: RunDetail) {
  return notDoneLine(run.completed ? 'Missed' : 'Not done', run.tasks.filter((task) => !task.complete && task.monitor !== 'IOS'))
}

// What to debrief, from the saved run: refusals, missed steps (not after a
// Fail: the steps table and the reason show it) and tips.
function discussPoints(run: RunDetail) {
  const points: Array<{ text: string; tone: 'bad' | 'info' }> = []
  const notDone = discussNotDoneLine(run.result, missedLine(run))

  if (run.failReason) {
    points.push({ text: run.failReason, tone: 'bad' })
  }

  traineeRefusals(run).forEach((text) => points.push({ text: `Refused: ${text}`, tone: 'bad' }))

  if (notDone) {
    points.push({ text: notDone, tone: 'bad' })
  }

  if (run.mode === 'PRACTICE' && run.aidsUsed && run.aidsUsed.showMe + run.aidsUsed.locate > 0) {
    const total = run.aidsUsed.showMe + run.aidsUsed.locate

    points.push({ text: `Used tips ${total} ${total === 1 ? 'time' : 'times'} (Show me ${run.aidsUsed.showMe} · Locate ${run.aidsUsed.locate})`, tone: 'info' })
  }

  return points
}

// The saved run's steps; a lesson with several trains as one table (older
// runs whose steps carry no train keep the list).
function runSteps(run: RunDetail) {
  const steps: RunRecordStep[] = run.tasks.map((task, index) => ({
    complete: task.complete,
    critical: task.critical,
    id: task.id,
    key: `${index}-${task.label}`,
    label: task.label,
    monitor: task.monitor,
    place: task.monitor ? getScenarioTaskPlaceTag(task.monitor) : undefined,
    trainId: task.trainId,
  }))

  return { stepTable: buildRunStepTable(steps, { result: run.result, scenarioId: run.scenarioId }), steps }
}

function readParam(name: string) {
  return new URLSearchParams(window.location.search).get(name) ?? ''
}

// Keeps the chosen run and trainee in the address, so a link opens the same view.
function writeParams(params: Record<string, string>) {
  const search = new URLSearchParams(Object.entries(params).filter(([, value]) => value)).toString()

  window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}`)
}

// Past runs as one table to filter and sort; a run opens in a side panel with
// its result, what to debrief, its steps and every action. Trainees see only
// their own runs.
function HistoryScreen({ onNavigate, onSignOut, user }: HistoryScreenProps) {
  const isTrainer = user.role === 'trainer'
  const [traineeId, setTraineeId] = useState(() => (isTrainer ? readParam('trainee') : user.id))
  const [selectedId, setSelectedId] = useState(() => readParam('run'))
  // The runs of one trainee choice, kept with that choice: a slow answer for
  // an earlier choice never shows under a later one (OCC-16).
  const [loaded, setLoaded] = useState<{ error?: string; key: string; runs?: RunSummary[] } | null>(null)
  const [detail, setDetail] = useState<RunDetail | null>(null)
  const [trainees, setTrainees] = useState<TraineeAccount[]>([])
  const [traineesFailed, setTraineesFailed] = useState(false)
  const [traineesAttempt, setTraineesAttempt] = useState(0)
  const [detailError, setDetailError] = useState('')
  const [resultFilter, setResultFilter] = useState<ResultFilter>('all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ ascending: boolean; key: SortKey }>({ ascending: false, key: 'date' })
  const closeRun = useCallback(() => setSelectedId(''), [])
  // The notes as last read or written, on the run's row and detail (CSV, print).
  const takeRecord = useCallback((record: RunNotesRecord) => {
    const patch = { notes: record.notes, notesStatus: record.status, notesVersion: record.version, signed: record.signed ?? undefined }

    setDetail((current) => (current?.id === record.runId ? { ...current, ...patch } : current))
    setLoaded((current) => (current?.runs ? { ...current, runs: current.runs.map((run) => (run.id === record.runId ? { ...run, ...patch } : run)) } : current))
  }, [])
  const title = isTrainer ? 'Run history' : 'My runs'

  useDocumentTitle(title)

  // The trainee list for the filter; a failure says so, with a retry (OCC-17).
  useEffect(() => {
    if (!isTrainer) {
      return undefined
    }

    let current = true

    void exerciseApi.trainees()
      .then((result) => {
        if (current) {
          setTrainees(result.trainees)
          setTraineesFailed(false)
        }
      })
      .catch(() => {
        if (current) {
          setTraineesFailed(true)
        }
      })

    return () => {
      current = false
    }
  }, [isTrainer, traineesAttempt])

  const runsKey = isTrainer ? traineeId : user.id

  useEffect(() => {
    let current = true

    void historyApi.runs(isTrainer ? traineeId || undefined : undefined)
      .then((result) => {
        if (current) {
          setLoaded({ key: runsKey, runs: result.runs })
        }
      })
      .catch((loadError: Error) => {
        if (current) {
          setLoaded({ error: loadError.message, key: runsKey })
        }
      })

    return () => {
      current = false
    }
  }, [isTrainer, runsKey, traineeId])

  const runs = loaded?.key === runsKey ? loaded.runs ?? null : null
  const error = [loaded?.key === runsKey ? loaded.error : '', detailError].filter(Boolean).join(' ')

  useEffect(() => {
    writeParams({ run: selectedId, trainee: isTrainer ? traineeId : '' })

    if (!selectedId) {
      return
    }

    let current = true

    void historyApi.run(selectedId)
      .then((result) => {
        if (current) {
          setDetail(result.run)
          setDetailError('')
        }
      })
      .catch((loadError: Error) => {
        if (current) {
          setDetailError(loadError.message)
        }
      })

    return () => {
      current = false
    }
  }, [isTrainer, selectedId, traineeId])

  const shownDetail = detail?.id === selectedId ? detail : null
  const shownRuns = useMemo(() => {
    const text = search.trim().toLowerCase()

    return sortRuns(
      (runs ?? []).filter((run) => matchesResult(run, resultFilter)
        && (!text || run.scenarioTitle.toLowerCase().includes(text) || traineeNames(run).toLowerCase().includes(text))),
      sort.key,
      sort.ascending,
    )
  }, [resultFilter, runs, search, sort])

  const sortBy = (key: SortKey) => setSort((current) => (
    current.key === key ? { ascending: !current.ascending, key } : { ascending: key === 'trainee' || key === 'scenario', key }
  ))
  const header = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : undefined} className={undefined}>
      <button type="button" className="table-sort" onClick={() => sortBy(key)}>
        {label}
        <span aria-hidden="true">{sort.key === key ? (sort.ascending ? '↑' : '↓') : ''}</span>
      </button>
    </th>
  )

  return (
    <AppShell
      actions={(
        <button
          type="button"
          disabled={!runs || shownRuns.length === 0}
          onClick={() => downloadCsv(exportFileName('occ-runs', isTrainer ? traineeId || 'all' : user.id, new Date().toISOString().slice(0, 10)), runsToCsv(shownRuns))}
          title={runs ? `Exports the ${shownRuns.length} ${shownRuns.length === 1 ? 'run' : 'runs'} shown` : undefined}
        >
          Export CSV
        </button>
      )}
      active="history"
      onNavigate={onNavigate}
      onSignOut={onSignOut}
      pageClassName="history-page"
      title={title}
      user={user}
    >
      <PrintHeader />
      {error && <p className="trainer-console-notice is-warning" role="alert">{error}</p>}
      {traineesFailed && (
        <p className="trainer-console-notice is-warning" role="alert">
          Trainee list not loaded.{' '}
          <button type="button" onClick={() => setTraineesAttempt((attempt) => attempt + 1)}>Try again</button>
        </p>
      )}

      <div className="table-filters" role="search" aria-label="Filter runs">
        {isTrainer && (
          <SelectField
            ariaLabel="Trainee"
            value={traineeId}
            options={[{ label: 'All trainees', value: ALL_TRAINEES }, ...trainees.map((trainee) => ({ label: trainee.name, value: trainee.id }))]}
            onChange={(value) => {
              setTraineeId(value)
              setSelectedId('')
            }}
          />
        )}
        <div
          aria-label="Result"
          className="segmented is-inline"
          onKeyDown={(event) => onRovingKeyDown(event, resultFilters.map((filter) => filter.value), resultFilter, setResultFilter)}
          role="radiogroup"
        >
          {resultFilters.map((filter) => (
            <button
              aria-checked={resultFilter === filter.value}
              className={resultFilter === filter.value ? 'is-active' : undefined}
              key={filter.value}
              onClick={() => setResultFilter(filter.value)}
              role="radio"
              tabIndex={resultFilter === filter.value ? 0 : -1}
              type="button"
            >
              {filter.label}
            </button>
          ))}
        </div>
        <input
          aria-label="Search runs"
          className="table-search"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={isTrainer ? 'Search scenario or trainee' : 'Search scenario'}
          type="search"
          value={search}
        />
        <span className="table-count">{runs ? `${shownRuns.length} of ${runs.length}` : '…'}</span>
      </div>

      <section className="trainer-console-panel table-card" aria-label="Runs">
        {!runs && !error ? (
          <SkeletonRows columns={isTrainer ? 6 : 5} />
        ) : runs && runs.length === 0 ? (
          <EmptyState
            icon="runs"
            text={isTrainer ? 'A run is saved when it ends or is stopped.' : 'Your runs appear here once your trainer saves them.'}
            title="No runs yet"
          />
        ) : runs && shownRuns.length === 0 ? (
          <EmptyState
            action={<button type="button" onClick={() => { setResultFilter('all'); setSearch('') }}>Clear filters</button>}
            icon="search"
            text="No run matches these filters."
            title="Nothing found"
          />
        ) : (
          <table className="data-table history-runs">
            <thead>
              <tr>
                {header('date', 'Date')}
                {isTrainer && header('trainee', 'Trainee')}
                {header('scenario', 'Scenario')}
                <th>Mode</th>
                <th>Time</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {shownRuns.map((run) => (
                <tr
                  aria-selected={run.id === selectedId}
                  className={run.id === selectedId ? 'is-selected' : undefined}
                  key={run.id}
                  onClick={() => setSelectedId(run.id)}
                >
                  <td className="is-muted">{formatRunTime(run.startedAt ?? run.completedAt)}</td>
                  {isTrainer && <td>{traineeNames(run) || '—'}</td>}
                  <td>
                    <button type="button" className="table-link" onClick={(event) => { event.stopPropagation(); setSelectedId(run.id) }}>
                      {run.scenarioTitle}
                    </button>
                  </td>
                  <td className="is-muted">{modeLabel(run.mode)}</td>
                  <td className="is-muted">{run.durationLabel ?? '—'}</td>
                  <td><ResultPill completed={run.completed} result={run.result} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {selectedId && (
        <SidePanel
          actions={shownDetail && (
            <>
              <button
                type="button"
                onClick={() => downloadCsv(
                  exportFileName('occ-run', shownDetail.trainees.map((trainee) => trainee.id).join('-'), (shownDetail.startedAt ?? '').slice(0, 10), shownDetail.scenarioTitle),
                  runToCsv(shownDetail),
                )}
              >
                Export CSV
              </button>
              <button type="button" onClick={() => window.print()}>Print / PDF</button>
            </>
          )}
          className="history-detail"
          onClose={closeRun}
          title={shownDetail?.scenarioTitle ?? 'Loading…'}
          wide
        >
          {!shownDetail ? (
            <>
              <SkeletonBlock height={110} />
              <SkeletonBlock height={80} />
              <SkeletonRows columns={3} rows={4} />
            </>
          ) : (
            <RunRecord
              actions={shownDetail.actions.map((action, index) => ({
                key: `${action.at}-${index}`,
                refused: action.accepted === false,
                result: action.accepted === false ? `Refused${action.detail ? `: ${action.detail}` : ''}` : 'Done',
                text: `${describeAction(action.actionType)}${action.subject ? ` · ${action.subject}` : ''}`,
                time: formatClock(new Date(action.at)),
                who: `${action.actor ?? '—'}${action.actorRole ? ` (${action.actorRole})` : ''}`,
              }))}
              discuss={discussPoints(shownDetail)}
              discussEmpty={shownDetail.completed ? 'Nothing to flag: a clean run.' : 'Nothing to flag.'}
              ended
              facts={summaryFacts(shownDetail)}
              heading={(
                <p className="history-people">
                  {shownDetail.trainees.length > 0 ? shownDetail.trainees.map((trainee) => (
                    isTrainer
                      ? <button key={trainee.id} type="button" onClick={() => onNavigate('/progress', `?trainee=${encodeURIComponent(trainee.id)}`)}>{trainee.name}</button>
                      : <span key={trainee.id}>{trainee.name}</span>
                  )) : <span>No trainee</span>}
                </p>
              )}
              notes={isTrainer ? (
                <RunNotes
                  key={shownDetail.id}
                  onRecord={takeRecord}
                  open
                  runId={shownDetail.id}
                  title={`${shownDetail.scenarioTitle}, ${formatRunTime(shownDetail.startedAt ?? shownDetail.completedAt)}`}
                  userId={user.id}
                />
              ) : (shownDetail.notes || shownDetail.signed) ? (
                <section className="run-notes">
                  <div className="run-notes-head"><h3>Trainer notes</h3></div>
                  <NotesOnRecord notes={shownDetail.notes} signed={shownDetail.signed} status={shownDetail.notesStatus} />
                </section>
              ) : null}
              outcome={getRunOutcomeView({
                completed: shownDetail.completed,
                done: shownDetail.tasks.filter((task) => task.complete).length,
                failReason: shownDetail.failReason,
                missedLine: missedLine(shownDetail),
                result: shownDetail.result,
                total: shownDetail.tasks.length,
              })}
              {...runSteps(shownDetail)}
            />
          )}
        </SidePanel>
      )}
    </AppShell>
  )
}

export default HistoryScreen

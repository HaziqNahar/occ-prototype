import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { toRunSummary } from '../../src/history'
import { formatResult } from '../../src/historyClient'
import { progressToCsv, runsToCsv, runToCsv } from '../../src/historyExport'
import { summarizeProgress } from '../../src/history'

// Pass, Fail or Stopped only (client rule, 15 Dec): no score anywhere a person
// reads a result: the console, the report, History, the CSV, the print and the
// Progress page. A run saved before the rule reads as Pass, Fail or Stopped.

// Old stored runs: the result alone, nothing else of the old scoring.
const old = toRunSummary({
  id: 'old#1',
  notes: '',
  summary: { lifecycle: 'COMPLETE', rejectedActions: 3, result: 'NEEDS REVIEW', scenarioTitle: 'Train Launch', score: 64, trainees: [{ id: 'alex.tan', name: 'Alex Tan' }] },
})

assert.equal(old.result, 'STOPPED')
assert.equal(formatResult(old.result), 'Stopped')
assert.equal(formatResult('PASS'), 'Pass')
assert.equal(formatResult('FAIL'), 'Fail')
assert.equal(formatResult('IN PROGRESS'), 'In progress')
assert.equal(toRunSummary({ id: 'x', notes: '', summary: { result: 'PASS' } }).result, 'PASS')
assert.equal('score' in old, false)
assert.equal('rejectedActions' in old, false)

// CSV: no score or wrong-action column or cell.
const csvs = [
  runsToCsv([old]),
  runToCsv({ ...old, actions: [], tasks: [] }),
  progressToCsv(summarizeProgress({ id: 'alex.tan', name: 'Alex Tan' }, [old])),
]

csvs.forEach((csv) => {
  assert.doesNotMatch(csv, /score|wrong action|average|needs review|\b64\b/i)
  assert.match(csv, /STOPPED|Stopped/i)
})

// The screens and the exports carry no score or Needs review text.
const files = [
  'src/screens/ExercisePanel.tsx',
  'src/screens/HistoryScreen.tsx',
  'src/screens/ProgressScreen.tsx',
  'src/screens/ReportScreen.tsx',
  'src/historyExport.ts',
  'src/components/ResultPill.tsx',
  'src/monitorLock.ts',
]

for (const file of files) {
  const source = (await readFile(new URL(`../../${file}`, import.meta.url), 'utf8'))
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')

  assert.doesNotMatch(source, /Needs review|NEEDS_REVIEW|NEEDS REVIEW|Score %|Average score|>Score<|>Wrong<|wrong action|ScoreTrend|\.score\b/, file)
}

console.log('resultsOnly tests passed')

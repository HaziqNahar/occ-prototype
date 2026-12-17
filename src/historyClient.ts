import { apiRequest } from './authClient'
import { formatDateTime } from './history'
import type { RunDetail, RunSummary, TraineeProgress } from './history'

// Past runs and trainee progress (docs/production-plan.md, phase 6). A trainee
// gets only their own; the server enforces it. Notes are written through
// saveRunNotes (backendClient), with the run and version, on every screen.
export const historyApi = {
  progress: (traineeId?: string) => apiRequest<{ progress: TraineeProgress }>(
    `/api/progress${traineeId ? `?trainee=${encodeURIComponent(traineeId)}` : ''}`,
  ),
  run: (id: string) => apiRequest<{ run: RunDetail }>(`/api/history/${encodeURIComponent(id)}`),
  runs: (traineeId?: string) => apiRequest<{ runs: RunSummary[] }>(
    `/api/history${traineeId ? `?trainee=${encodeURIComponent(traineeId)}` : ''}`,
  ),
}

// DD/MM/YYYY HH:MM, as on the console and the report.
export function formatRunTime(value: string | undefined) {
  return formatDateTime(value)
}

// Pass, Fail or Stopped. A report from before Pass/Fail only may still say
// "Needs review" or "In progress": it reads as Stopped.
export function formatResult(result: string) {
  return result === 'PASS' ? 'Pass' : result === 'FAIL' ? 'Fail' : result === 'IN PROGRESS' ? 'In progress' : 'Stopped'
}

// Saves a CSV file. The byte-order mark makes Excel read it as UTF-8.
export function downloadCsv(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')

  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

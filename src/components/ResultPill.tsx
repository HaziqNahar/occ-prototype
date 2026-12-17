import { formatResult } from '../historyClient'

// A run's result as a small coloured label: green pass, red fail, grey stopped.
function ResultPill({ completed = true, result }: { completed?: boolean; result: string }) {
  const tone = !completed || result === 'IN PROGRESS' || result === 'STOPPED' ? 'open' : result === 'PASS' ? 'pass' : 'fail'

  return <span className={`result-pill is-${tone}`}>{completed ? formatResult(result) : 'Stopped'}</span>
}

export default ResultPill

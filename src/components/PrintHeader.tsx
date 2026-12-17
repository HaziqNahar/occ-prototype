import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import sbsTransitLogo from '../assets/sbs-transit-logo.png'
import { formatDateTime } from '../history'

// One line at the top of a printed page: logo, product name and the date it
// was printed. Shown on paper only.
function PrintHeader() {
  const [printedAt, setPrintedAt] = useState(() => new Date())

  useEffect(() => {
    // Render the new time before the browser lays out the page for print.
    const update = () => flushSync(() => setPrintedAt(new Date()))

    window.addEventListener('beforeprint', update)
    return () => window.removeEventListener('beforeprint', update)
  }, [])

  return (
    <div className="print-header">
      <img src={sbsTransitLogo} alt="SBS Transit" />
      <span aria-hidden="true">·</span>
      <span>OCC Training Simulator</span>
      <span aria-hidden="true">·</span>
      <span>{formatDateTime(printedAt)}</span>
    </div>
  )
}

export default PrintHeader

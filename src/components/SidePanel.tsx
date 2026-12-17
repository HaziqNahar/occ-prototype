import { useId, useRef } from 'react'
import type { ReactNode } from 'react'
import { useDialogFocus } from './useDialogFocus'

type SidePanelProps = {
  // Buttons beside the title (e.g. Export, Print).
  actions?: ReactNode
  children: ReactNode
  className?: string
  onClose: () => void
  title: ReactNode
  wide?: boolean
}

// A panel that slides in from the right over the page, for a form or one
// record. Escape, the × or a click outside closes it. While it is open the
// page behind is out of reach: focus moves in (to a field marked
// data-autofocus, else the panel), Tab stays in, and on close the focus goes
// back to the button that opened it.
function SidePanel({ actions, children, className, onClose, title, wide }: SidePanelProps) {
  const titleId = useId()
  const panelRef = useRef<HTMLElement>(null)

  useDialogFocus(panelRef, onClose)

  return (
    <div className="side-panel-backdrop" onClick={onClose}>
      <aside
        aria-labelledby={titleId}
        aria-modal="true"
        className={`side-panel ${wide ? 'is-wide' : ''} ${className ?? ''}`}
        onClick={(event) => event.stopPropagation()}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="side-panel-head">
          <h2 id={titleId}>{title}</h2>
          {actions && <div className="side-panel-actions">{actions}</div>}
          <button type="button" className="side-panel-close" aria-label="Close" onClick={onClose}>×</button>
        </header>
        {children}
      </aside>
    </div>
  )
}

export default SidePanel

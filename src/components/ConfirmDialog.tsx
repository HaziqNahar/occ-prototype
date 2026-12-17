import { useRef } from 'react'
import { useDialogFocus } from './useDialogFocus'

export type ConfirmRequest = {
  confirmLabel: string
  onConfirm: () => void
  text: string
  title: string
}

// Asks before an action that ends a run. Cancel has the focus, so Enter does
// nothing harmful; Escape or a click outside cancels. Tab stays in the dialog
// and the focus goes back to the button that opened it.
function ConfirmDialog({ onCancel, request }: { onCancel: () => void; request: ConfirmRequest }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useDialogFocus(dialogRef, onCancel, cancelRef)

  return (
    <div className="confirm-backdrop" onClick={onCancel}>
      <div
        aria-describedby="confirm-text"
        aria-labelledby="confirm-title"
        aria-modal="true"
        className="confirm-dialog"
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="alertdialog"
        tabIndex={-1}
      >
        <h2 id="confirm-title">{request.title}</h2>
        <p id="confirm-text">{request.text}</p>
        <div className="confirm-actions">
          <button type="button" ref={cancelRef} onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className="is-danger"
            onClick={() => {
              onCancel()
              request.onConfirm()
            }}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export default ConfirmDialog

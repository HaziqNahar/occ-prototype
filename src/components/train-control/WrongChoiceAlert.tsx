import type { WrongChoiceAlert as WrongChoiceAlertLines } from '../../training-scenarios/wrongChoiceAlerts'
import usePopupDrag from './usePopupDrag'
import Win98HtmlButton from './Win98HtmlButton'

// The procedure's "pop-up window alert" for a wrong Launch / Withdrawal choice,
// in the Command confirmation window's look. The dialog underneath stays open.
function WrongChoiceAlert({ alert, onClose }: { alert: WrongChoiceAlertLines; onClose: () => void }) {
  const drag = usePopupDrag()

  return (
    <div
      aria-labelledby="wrong-choice-alert-title"
      className="train-command-confirmation wrong-choice-alert"
      data-testid="wrong-choice-alert"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      role="alertdialog"
      style={drag.style}
    >
      <div className="train-command-confirmation__title" id="wrong-choice-alert-title" {...drag.titleBarProps}>Alert</div>
      <fieldset>
        <div className="wrong-choice-alert__lines">
          <div>{alert.line1}</div>
          <div>{alert.line2}</div>
        </div>
      </fieldset>
      <div className="train-command-confirmation__actions wrong-choice-alert__actions">
        <span />
        <Win98HtmlButton onClick={onClose}>Close</Win98HtmlButton>
      </div>
    </div>
  )
}

export default WrongChoiceAlert

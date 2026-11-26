import { getPendingTrainingScenarioMessage } from '../trainingScenarios'
import type { DispatchSessionCommand } from '../useOccSession'
import type { OccSessionState } from '../types'
import Win98HtmlButton from './train-control/Win98HtmlButton'

// A simulated message the trainee must acknowledge, shown on the Line Map in
// every training mode (Train Withdrawal step 5: the CSO declares train clear).
function ScenarioMessagePrompt({ dispatch, session }: { dispatch: DispatchSessionCommand; session: OccSessionState }) {
  const message = getPendingTrainingScenarioMessage(session)

  if (!message) {
    return null
  }

  return (
    <aside aria-label={`${message.from} message`} className="scenario-message" role="alertdialog">
      <div className="train-command-confirmation__title">{message.from} · Train {message.trainId}</div>
      <p>{message.text}</p>
      <div className="scenario-message__actions">
        <Win98HtmlButton onClick={() => void dispatch({ messageId: message.id, type: 'SCENARIO_MESSAGE_ACK' })}>
          Acknowledge
        </Win98HtmlButton>
      </div>
    </aside>
  )
}

export default ScenarioMessagePrompt

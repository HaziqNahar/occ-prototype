import { useState } from 'react'
import type { ChangeEvent } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { UNAVAILABLE_REASON } from '../../commandResult'
import type { CommandOutcome } from '../../commandResult'
import type { TrainState } from '../../types'
import { useCommandResult } from '../../useCommandResult'
import ScadaNumberSpinner from './ScadaNumberSpinner'
import usePopupDrag from './usePopupDrag'
import Win98HtmlButton from './Win98HtmlButton'

function splitDigits(value: string, length: number) {
  return value.replace(/\D/g, '').padStart(length, '0').slice(-length).split('')
}

function clampDigit(value: number) {
  return Math.max(0, Math.min(9, value))
}

function PtiInitialisationDialog({
  onApply,
  onClose,
  train,
}: {
  // Sends the command; resolves with the server's answer. The dialog closes
  // only when it is accepted, and otherwise shows the reason.
  onApply: (label: string, numbers: { scheduleNumber: string; trainNumber: string }) => Promise<CommandOutcome>
  onClose: () => void
  train: TrainState
}) {
  const popupDrag = usePopupDrag()
  const command = useCommandResult()
  const [carNumberDigits, setCarNumberDigits] = useState(['0', '0', '0'])
  const [trainNumberDigits, setTrainNumberDigits] = useState(() => splitDigits(train.trainNumber ?? train.id.padStart(3, '0'), 3))
  const [scheduleNumberDigits, setScheduleNumberDigits] = useState(() => splitDigits(train.scheduleNumber ?? '0000', 4))
  const [destinationNumberDigits, setDestinationNumberDigits] = useState(['0', '0', '0'])

  const updateDigit =
    (setter: Dispatch<SetStateAction<string[]>>, index: number) =>
    (event: ChangeEvent<HTMLInputElement>) => {
      const parsed = Number.parseInt(event.currentTarget.value.replace(/\D/g, '').slice(-1), 10)

      setter((current) => current.map((digit, digitIndex) => (
        digitIndex === index ? String(clampDigit(Number.isFinite(parsed) ? parsed : 0)) : digit
      )))
    }

  const stepDigit =
    (setter: Dispatch<SetStateAction<string[]>>, index: number) =>
    (delta: -1 | 1) => {
      setter((current) => current.map((digit, digitIndex) => {
        if (digitIndex !== index) {
          return digit
        }

        return String(clampDigit((Number.parseInt(digit, 10) || 0) + delta))
      }))
    }

  const renderDigitGroup = (
    digits: string[],
    setter: Dispatch<SetStateAction<string[]>>,
    fieldLabel: string,
  ) => (
    <div className="pti-dialog__digit-group">
      {digits.map((digit, index) => (
        <ScadaNumberSpinner
          ariaLabel={`${fieldLabel} digit ${index + 1}`}
          className="pti-dialog__digit-spinner"
          key={`${fieldLabel}-${index}`}
          max={9}
          min={0}
          onChange={updateDigit(setter, index)}
          onStep={stepDigit(setter, index)}
          value={digit}
        />
      ))}
    </div>
  )

  const applyPtiInitialisation = async () => {
    const trainNumber = trainNumberDigits.join('')
    const scheduleNumber = scheduleNumberDigits.join('')
    const destinationNumber = destinationNumberDigits.join('')
    const label = `PTI initialisation ${trainNumber} - ${scheduleNumber} - ${destinationNumber}`

    // A refused input: no "Command successful", and this dialog stays open with the reason.
    const outcome = await command.run(label, () => onApply(label, { scheduleNumber, trainNumber }))

    if (outcome.accepted) {
      onClose()
    }
  }

  return (
    <div
      className="arrival-time-dialog pti-dialog"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      style={popupDrag.style}
    >
      {/* Title as on the client's dialog for the launch train at RT1 (Launch step 5). */}
      <div className="arrival-time-dialog__title pti-dialog__title" {...popupDrag.titleBarProps}>
        Train identification on Fixed Block Fixed Block 207
      </div>
      <div className="arrival-time-dialog__body pti-dialog__body">
        <fieldset className="arrival-time-dialog__fieldset pti-dialog__fieldset">
          <div className="pti-dialog__labels">
            <span>Car number</span>
            <span>Train number</span>
            <span>Schedule number</span>
            <span>Destination number</span>
          </div>
          <div className="pti-dialog__values">
            {renderDigitGroup(carNumberDigits, setCarNumberDigits, 'Car number')}
            <span className="pti-dialog__separator">-</span>
            {renderDigitGroup(trainNumberDigits, setTrainNumberDigits, 'Train number')}
            <span className="pti-dialog__separator">-</span>
            {renderDigitGroup(scheduleNumberDigits, setScheduleNumberDigits, 'Schedule number')}
            <span className="pti-dialog__separator">-</span>
            {renderDigitGroup(destinationNumberDigits, setDestinationNumberDigits, 'Destination number')}
          </div>
        </fieldset>

        {command.result.state !== 'idle' ? (
          <fieldset className="arrival-time-dialog__fieldset arrival-time-dialog__fieldset--status">
            <legend>Status</legend>
            <output>{command.text}</output>
          </fieldset>
        ) : null}

        <div className="arrival-time-dialog__actions pti-dialog__actions">
          <Win98HtmlButton disabled title={UNAVAILABLE_REASON}>Help</Win98HtmlButton>
          <span />
          <Win98HtmlButton disabled={command.pending} onClick={() => void applyPtiInitialisation()}>Apply</Win98HtmlButton>
          <Win98HtmlButton onClick={onClose}>Close</Win98HtmlButton>
        </div>
      </div>
    </div>
  )
}

export default PtiInitialisationDialog

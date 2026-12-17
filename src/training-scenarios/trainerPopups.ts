import type { OccSessionState, TrainerPopup } from '../types'

// Short notices for the trainer's console only (the trainee's screens never
// show them), each live for 10 seconds from the server instant the change was
// finished (session-commands/stamps.ts stamps `at`).

export const TRAINER_POPUP_SECONDS = 10
// Popups kept in the session; older ones are dropped as new ones come in.
const TRAINER_POPUP_KEEP = 8

export const LAUNCH_GIVE_BACK_POPUP = 'SKG back in Auto, S613–S617 set. (In real operation the controller does this.)'

export function getManualRoutingPopup(panelCode: string) {
  return `${panelCode} in Manual (OCCM). Trains still run through.`
}

export function addTrainerPopup(session: OccSessionState, text: string): OccSessionState {
  const last = Number(session.trainerPopups?.at(-1)?.id.replace('popup-', '')) || 0
  const popup: TrainerPopup = { id: `popup-${last + 1}`, text }

  return { ...session, trainerPopups: [...(session.trainerPopups ?? []), popup].slice(-TRAINER_POPUP_KEEP) }
}

// The popups still live at the server instant `nowMs`.
export function getLiveTrainerPopups(session: Pick<OccSessionState, 'trainerPopups'>, nowMs: number): TrainerPopup[] {
  return (session.trainerPopups ?? []).filter((popup) => (
    popup.at !== undefined && nowMs - popup.at < TRAINER_POPUP_SECONDS * 1000
  ))
}

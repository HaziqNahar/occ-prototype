import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function focusablesIn(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.getClientRects().length > 0)
}

// The page behind an open dialog: every element beside the dialog's own
// ancestors is made inert, so neither Tab nor a screen reader reaches it.
function makePageInert(dialog: HTMLElement) {
  const madeInert: HTMLElement[] = []
  let node: HTMLElement | null = dialog

  while (node?.parentElement && node !== document.body) {
    const parent: HTMLElement = node.parentElement

    for (const sibling of parent.children) {
      if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert && sibling.tagName !== 'SCRIPT') {
        sibling.inert = true
        madeInert.push(sibling)
      }
    }

    node = parent
  }

  return () => madeInert.forEach((element) => {
    element.inert = false
  })
}

// A modal dialog's keyboard rules: focus moves in when it opens (to an
// element marked data-autofocus, else initialFocus, else the dialog itself),
// Tab and Shift+Tab stay inside, Escape closes, and on close focus goes back
// to the control that opened it.
export function useDialogFocus(
  dialogRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocus?: RefObject<HTMLElement | null>,
) {
  // The latest onClose, so a page that re-renders every second neither
  // re-adds the listener nor moves the focus.
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const dialog = dialogRef.current

    if (!dialog) {
      return undefined
    }

    const opener = document.activeElement instanceof HTMLElement && !dialog.contains(document.activeElement)
      ? document.activeElement
      : null
    const restorePage = makePageInert(dialog)

    if (!dialog.contains(document.activeElement)) {
      const target = dialog.querySelector<HTMLElement>('[data-autofocus]') ?? initialFocus?.current ?? dialog
      target.focus()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      // Only the dialog on top answers.
      const dialogs = document.querySelectorAll('[aria-modal="true"]')

      if (dialogs[dialogs.length - 1] !== dialog) {
        return
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }

      if (event.key !== 'Tab') {
        return
      }

      const items = focusablesIn(dialog)
      const active = document.activeElement

      if (items.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }

      const first = items[0]
      const last = items[items.length - 1]

      if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      restorePage()

      if (opener?.isConnected && !opener.closest('[inert]') && !(opener as HTMLButtonElement).disabled) {
        opener.focus()
      }
    }
    // Runs once per opening: the dialog element and its first focus do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}

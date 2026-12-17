import { useEffect, useRef } from 'react'

const TOAST_MS = 4000

// A short confirmation at the bottom right ("Ben Ong saved."), gone after a
// few seconds. Errors stay on the page instead. The time runs from when the
// toast appears: a page re-rendering, or a new onClose, does not restart it
// (M7). A new message is a new toast: give it a new key.
function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const timer = window.setTimeout(() => onCloseRef.current(), TOAST_MS)

    return () => window.clearTimeout(timer)
  }, [message])

  return (
    <div className="toast" role="status">
      <span className="toast-tick" aria-hidden="true">✓</span>
      <span>{message}</span>
      <button type="button" aria-label="Dismiss" onClick={onClose}>×</button>
    </div>
  )
}

export default Toast

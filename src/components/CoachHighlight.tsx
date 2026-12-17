import { useEffect, useRef, useState } from 'react'

type CoachHighlightProps = {
  find: () => HTMLElement | null
  onDone: (found: boolean) => void
  // A row in a list, or a control in the inspector's scrolling page, is
  // scrolled into view first (a lesson's train may be far down the timetable).
  // Each new element is revealed as Show me moves on to the next click.
  // Only elements in a list are scrolled: the SCADA picture itself pans.
  reveal?: (element: HTMLElement) => boolean
  variant: 'outline' | 'ring'
}

type Box = { height: number; left: number; top: number; width: number }

// Shown for 6 s from the last move on to a new element (the trainee's next
// click), and never past 30 s in all.
const SHOW_FOR_MS = 6000
const SHOW_AT_MOST_MS = 30_000
// How long to look for the target (the Line Map may still be panning).
const LOOK_FOR_MS = 800

// Show me / Locate (docs/training-layer-plan.md, piece 3): an outline or a
// pulsing ring drawn over the target. It follows the element while it shows,
// so a moving train keeps its ring, and never takes clicks.
const NEVER = () => false

function CoachHighlight({ find, onDone, reveal = NEVER, variant }: CoachHighlightProps) {
  const [box, setBox] = useState<Box | null>(null)
  const findRef = useRef(find)
  const onDoneRef = useRef(onDone)
  const revealRef = useRef(reveal)

  useEffect(() => {
    findRef.current = find
    onDoneRef.current = onDone
  })

  useEffect(() => {
    const startedAt = performance.now()
    let shownSince = startedAt
    let shownElement: HTMLElement | null = null
    let frame = 0
    let found = false
    let revealed: HTMLElement | null = null
    let last = ''

    const tick = (now: number) => {
      const element = findRef.current()

      if (element && element !== revealed && revealRef.current(element)) {
        revealed = element
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }

      const rect = element?.getBoundingClientRect()
      const onScreen = rect && rect.width > 0 && rect.bottom > 0 && rect.right > 0
        && rect.top < window.innerHeight && rect.left < window.innerWidth

      if (onScreen) {
        found = true

        if (element !== shownElement) {
          shownElement = element
          shownSince = now
        }
      }

      const next = onScreen ? `${rect.left}|${rect.top}|${rect.width}|${rect.height}` : ''

      if (next !== last) {
        last = next
        setBox(onScreen ? { height: rect.height, left: rect.left, top: rect.top, width: rect.width } : null)
      }

      if (found ? now - shownSince > SHOW_FOR_MS || now - startedAt > SHOW_AT_MOST_MS : now - startedAt > LOOK_FOR_MS) {
        onDoneRef.current(found)
        return
      }

      frame = window.requestAnimationFrame(tick)
    }

    frame = window.requestAnimationFrame(tick)

    return () => window.cancelAnimationFrame(frame)
  }, [])

  if (!box) {
    return null
  }

  const pad = variant === 'ring' ? 14 : 4

  return (
    <div
      aria-hidden="true"
      className={`coach-highlight coach-highlight--${variant}`}
      data-testid="coach-highlight"
      style={{
        height: box.height + pad * 2,
        left: box.left - pad,
        top: box.top - pad,
        width: box.width + pad * 2,
      }}
    />
  )
}

export default CoachHighlight

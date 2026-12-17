import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'

export type SelectFieldOption<T extends string> = {
  label: string
  value: T
}

type SelectFieldProps<T extends string> = {
  ariaLabel: string
  onChange: (value: T) => void
  options: Array<SelectFieldOption<T>>
  value: T
}

// A dropdown. The button's name says what it is and what is chosen
// ("Incident: AM peak"). Enter, Space or the arrow keys open the list with
// the chosen option focused; the arrows, Home and End move; Enter picks;
// Escape closes and goes back to the button.
function SelectField<T extends string>({ ariaLabel, onChange, options, value }: SelectFieldProps<T>) {
  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const selectedOption = options.find((option) => option.value === value)
  const selectedLabel = selectedOption?.label ?? value

  // On opening, the chosen option (or the first) takes the focus.
  useEffect(() => {
    if (!isOpen) {
      return
    }

    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const chosen = items.find((item) => item.getAttribute('aria-selected') === 'true') ?? items[0]

    chosen?.focus()
  }, [isOpen])

  const close = () => {
    setIsOpen(false)
    triggerRef.current?.focus()
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1)
      : event.key === 'ArrowUp' ? Math.max(at - 1, 0)
        : event.key === 'Home' ? 0
          : event.key === 'End' ? items.length - 1
            : -1

    if (next >= 0) {
      event.preventDefault()
      items[next]?.focus()
    }
  }

  return (
    <div
      className={`select-field${isOpen ? ' is-open' : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && isOpen) {
          event.stopPropagation()
          close()
        }
      }}
      onBlur={(event) => {
        const nextFocus = event.relatedTarget as Node | null
        if (!nextFocus || !event.currentTarget.contains(nextFocus)) {
          setIsOpen(false)
        }
      }}
    >
      <button
        type="button"
        className="select-field-trigger"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label={`${ariaLabel}: ${selectedLabel}`}
        onClick={() => setIsOpen((current) => !current)}
        onKeyDown={(event) => {
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !isOpen) {
            event.preventDefault()
            setIsOpen(true)
          }
        }}
        ref={triggerRef}
      >
        <span>{selectedLabel}</span>
        <svg aria-hidden="true" className="select-field-chevron" viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" /></svg>
      </button>

      {isOpen ? (
        <div className="select-field-menu" role="listbox" aria-label={ariaLabel} onKeyDown={onMenuKeyDown} ref={menuRef}>
          {options.map((option) => (
            <button
              type="button"
              role="option"
              aria-selected={option.value === value}
              className={option.value === value ? 'is-active' : ''}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onChange(option.value)
                close()
              }}
              key={option.value}
              tabIndex={-1}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export default SelectField

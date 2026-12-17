import type { ReactNode } from 'react'

type Win98HtmlButtonProps = {
  children: ReactNode
  disabled?: boolean
  onClick?: () => void
  pressed?: boolean
  // Why a disabled button does nothing (shown on hover).
  title?: string
}

function Win98HtmlButton({
  children,
  disabled = false,
  onClick,
  pressed = false,
  title,
}: Win98HtmlButtonProps) {
  return (
    <button
      className={`train-inspector-button ${pressed ? 'is-toggle-active' : ''}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
      type="button"
    >
      {children}
    </button>
  )
}

export default Win98HtmlButton

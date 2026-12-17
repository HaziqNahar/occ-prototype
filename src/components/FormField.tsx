import { useId, useState } from 'react'
import type { InputHTMLAttributes, ReactNode } from 'react'

type FormFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'onChange' | 'value'> & {
  // Short, after the label: "8 characters or more".
  hint?: ReactNode
  label: string
  onChange: (value: string) => void
  value: string
}

// One field of the sign-in, set-up and account forms: the label, a short hint
// beside it, and the box. The label alone names the box, so tests and screen
// readers find it as "Password", not "Password 8 characters or more".
export function FormField({ hint, label, onChange, value, ...input }: FormFieldProps) {
  const id = useId()

  return (
    <div className="form-field">
      <FieldLabel hint={hint} hintId={`${id}-hint`} id={id} label={label} />
      <input
        {...input}
        aria-describedby={hint ? `${id}-hint` : undefined}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
    </div>
  )
}

// A password box with Show: the person can check what they typed before an
// admin password is saved, or on a shared classroom PC. The "again" box has
// none (toggle false): the first one is the one to check.
export function PasswordField({ hint, label, onChange, toggle = true, value, ...input }: Omit<FormFieldProps, 'type'> & { toggle?: boolean }) {
  const id = useId()
  const [shown, setShown] = useState(false)

  return (
    <div className="form-field">
      <FieldLabel hint={hint} hintId={`${id}-hint`} id={id} label={label} />
      <div className={toggle ? 'password-input' : undefined}>
        <input
          {...input}
          aria-describedby={hint ? `${id}-hint` : undefined}
          id={id}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          type={shown ? 'text' : 'password'}
          value={value}
        />
        {toggle && (
          <button aria-controls={id} aria-pressed={shown} onClick={() => setShown(!shown)} type="button">
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
    </div>
  )
}

function FieldLabel({ hint, hintId, id, label }: { hint?: ReactNode; hintId: string; id: string; label: string }) {
  return (
    <div className="form-field-label">
      <label htmlFor={id}>{label}</label>
      {hint && <span id={hintId}>{hint}</span>}
    </div>
  )
}

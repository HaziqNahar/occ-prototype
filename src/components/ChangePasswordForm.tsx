import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { getPasswordProblem, PASSWORD_MIN_LENGTH } from '../accounts'
import { PasswordField } from './FormField'

type ChangePasswordFormProps = {
  // Beside the main button: Cancel in the side panel, Sign out on the
  // first sign-in page.
  aside?: ReactNode
  className?: string
  onChange: (currentPassword: string, newPassword: string) => Promise<unknown>
  onDone: () => void
}

// Your own password: the current one, then the new one twice. Used from the
// sidebar (everyone) and at a first sign-in when the server asks for it.
function ChangePasswordForm({ aside, className, onChange, onDone }: ChangePasswordFormProps) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()

    const problem = (current ? null : 'Enter your current password.')
      ?? getPasswordProblem(next)
      ?? (next === again ? null : 'The two passwords do not match.')

    if (problem) {
      setError(problem)
      return
    }

    setBusy(true)
    setError('')

    try {
      await onChange(current, next)
      onDone()
    } catch (changeError) {
      setError(changeError instanceof Error ? changeError.message : 'The password was not changed.')
      setBusy(false)
    }
  }

  return (
    <form className={className} noValidate onSubmit={(event) => void submit(event)}>
      <PasswordField autoComplete="current-password" data-autofocus label="Current password" onChange={setCurrent} value={current} />
      <PasswordField autoComplete="new-password" hint={`${PASSWORD_MIN_LENGTH} characters or more`} label="New password" onChange={setNext} value={next} />
      <PasswordField autoComplete="new-password" label="New password again" onChange={setAgain} toggle={false} value={again} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="form-actions">
        {aside}
        <button className="is-primary" disabled={busy} type="submit">Change password</button>
      </footer>
    </form>
  )
}

export default ChangePasswordForm

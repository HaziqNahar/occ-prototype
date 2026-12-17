import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { getDisplayNameProblem, getPasswordProblem, getUsernameProblem, PASSWORD_MIN_LENGTH } from '../accounts'
import type { PublicUser } from '../accounts'
import sbsTransitLogo from '../assets/sbs-transit-logo.png'
import ChangePasswordForm from '../components/ChangePasswordForm'
import { FormField, PasswordField } from '../components/FormField'
import SetupSteps from '../components/SetupSteps'
import { useDocumentTitle } from '../components/useDocumentTitle'

type SignInPageProps = {
  message?: string
  // No accounts exist yet: create the first trainer, who becomes the admin.
  needsSetup: boolean
  onRetry: () => void
  onSetup: (account: { name: string; password: string; username: string }) => Promise<PublicUser>
  onSignIn: (username: string, password: string) => Promise<PublicUser>
  // firstRun: the admin account was just created (the app opens People).
  onSignedIn: (user: PublicUser, firstRun: boolean) => void
  unreachable: boolean
}

// The pages before the app: sign in, the first-run set-up and the server
// being out of reach. Flat on the page colour, no card, no picture.
function SignInPage({ message, needsSetup, onRetry, onSetup, onSignIn, onSignedIn, unreachable }: SignInPageProps) {
  if (unreachable) {
    return <ServerUnreachable onRetry={onRetry} />
  }

  return needsSetup
    ? <SetupPage onSetup={onSetup} onSignedIn={(user) => onSignedIn(user, true)} />
    : <SignInForm message={message} onSignIn={onSignIn} onSignedIn={(user) => onSignedIn(user, false)} />
}

function Brand() {
  return (
    <div className="auth-brand">
      <img src={sbsTransitLogo} alt="SBS Transit" />
      <p>OCC Training Simulator · North East Line</p>
    </div>
  )
}

// One narrow column in the middle of the page.
function AuthColumn({ children, labelledBy }: { children: ReactNode; labelledBy: string }) {
  return (
    <main className="auth-page">
      <section aria-labelledby={labelledBy} className="auth-column">
        <Brand />
        {children}
      </section>
    </main>
  )
}

// A page waiting for the training server (the sign-in check, a monitor's
// first copy of the session), or the server's reason it has none to show.
export function WaitingPage({ text }: { text: string }) {
  return (
    <AuthColumn labelledBy="waiting-text">
      <p className="auth-lead auth-waiting" id="waiting-text" role="status">{text}</p>
    </AuthColumn>
  )
}

function ServerUnreachable({ onRetry }: { onRetry: () => void }) {
  useDocumentTitle('Server not reachable')

  return (
    <AuthColumn labelledBy="auth-title">
      <h1 id="auth-title">Server not reachable</h1>
      <p className="auth-lead" role="alert">Check that the training server is running on the host PC.</p>
      <button className="auth-primary" onClick={onRetry} type="button">Try again</button>
    </AuthColumn>
  )
}

function SignInForm({ message, onSignIn, onSignedIn }: { message?: string; onSignIn: SignInPageProps['onSignIn']; onSignedIn: (user: PublicUser) => void }) {
  useDocumentTitle('Sign in')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()

    if (!username.trim() || !password) {
      setError('Enter your username and password.')
      return
    }

    setBusy(true)
    setError('')

    try {
      onSignedIn(await onSignIn(username, password))
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : 'Could not sign in.')
      setPassword('')
      setBusy(false)
    }
  }

  return (
    <AuthColumn labelledBy="auth-title">
      <form className="auth-form" noValidate onSubmit={(event) => void submit(event)}>
        <h1 id="auth-title">Sign in</h1>
        {message && <p className="auth-note" role="status">{message}</p>}
        <FormField autoCapitalize="none" autoComplete="username" label="Username" onChange={setUsername} spellCheck={false} value={username} />
        <PasswordField autoComplete="current-password" label="Password" onChange={setPassword} value={password} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="auth-primary" disabled={busy} type="submit">Sign in</button>
        <p className="auth-foot">No account, or forgot your password? Ask your trainer.</p>
      </form>
    </AuthColumn>
  )
}

// First run (set-up A): what the admin is for and the three first steps on
// the left, the admin's account on the right. To try the single-column
// design (B) instead, the left section is the part to replace.
function SetupPage({ onSetup, onSignedIn }: { onSetup: SignInPageProps['onSetup']; onSignedIn: (user: PublicUser) => void }) {
  useDocumentTitle('Create the admin account')
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()

    const problem = getDisplayNameProblem(name)
      ?? getUsernameProblem(username)
      ?? getPasswordProblem(password)
      ?? (password === confirm ? null : 'The two passwords do not match.')

    if (problem) {
      setError(problem)
      return
    }

    setBusy(true)
    setError('')

    try {
      onSignedIn(await onSetup({ name, password, username }))
    } catch (setupError) {
      setError(setupError instanceof Error ? setupError.message : 'The admin account was not created.')
      setBusy(false)
    }
  }

  return (
    <main className="auth-page auth-setup">
      <section className="auth-setup-intro">
        <Brand />
        <p className="auth-setup-title">First, create the admin account.</p>
        <p className="auth-setup-text">The admin adds trainers and trainees, resets passwords and switches accounts off.</p>
        <SetupSteps current={1} />
      </section>
      <section aria-labelledby="auth-title" className="auth-setup-form">
        <form className="auth-form" noValidate onSubmit={(event) => void submit(event)}>
          <h1 id="auth-title">Admin account</h1>
          <p className="auth-lead">This is also your trainer sign-in.</p>
          <FormField autoComplete="name" label="Full name" onChange={setName} value={name} />
          <FormField autoCapitalize="none" autoComplete="username" label="Username" onChange={setUsername} spellCheck={false} value={username} />
          <PasswordField autoComplete="new-password" hint={`${PASSWORD_MIN_LENGTH} characters or more`} label="Password" onChange={setPassword} value={password} />
          <PasswordField autoComplete="new-password" label="Password again" onChange={setConfirm} toggle={false} value={confirm} />
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="auth-primary" disabled={busy} type="submit">Create admin and add people</button>
          <p className="auth-foot">Lost this password? It can only be reset on the host PC.</p>
        </form>
      </section>
    </main>
  )
}

// The first sign-in rule (server setting, off by default): a password an
// admin set must be replaced before anything else.
export function ChoosePasswordPage({ onChange, onSignOut }: { onChange: (current: string, next: string) => Promise<unknown>; onSignOut: () => void }) {
  useDocumentTitle('Choose a new password')

  return (
    <AuthColumn labelledBy="auth-title">
      <h1 id="auth-title">Choose a new password</h1>
      <p className="auth-lead">Replace the password you were given.</p>
      <ChangePasswordForm
        aside={<button className="auth-quiet" onClick={onSignOut} type="button">Sign out</button>}
        className="auth-form"
        onChange={onChange}
        onDone={() => undefined}
      />
    </AuthColumn>
  )
}

// A signed-in person opened a page that is not for their role.
export function AccessNotice({ homeLabel, onHome, onSignOut, text, user }: { homeLabel: string; onHome: () => void; onSignOut: () => void; text: string; user: PublicUser }) {
  useDocumentTitle('Not available')

  return (
    <AuthColumn labelledBy="auth-title">
      <h1 id="auth-title">Not available</h1>
      <p className="auth-lead" role="alert">{text}</p>
      <p className="auth-foot">Signed in as {user.name}</p>
      <div className="form-actions is-start">
        <button className="auth-primary" onClick={onHome} type="button">{homeLabel}</button>
        <button className="auth-quiet" onClick={onSignOut} type="button">Sign out</button>
      </div>
    </AuthColumn>
  )
}

export default SignInPage

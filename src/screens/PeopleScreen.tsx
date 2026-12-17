import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { getDisplayNameProblem, getPasswordProblem, getUsernameProblem, PASSWORD_MIN_LENGTH } from '../accounts'
import type { PublicUser, UserRole } from '../accounts'
import { authApi } from '../authClient'
import AppShell from '../components/AppShell'
import ConfirmDialog from '../components/ConfirmDialog'
import type { ConfirmRequest } from '../components/ConfirmDialog'
import { FormField, PasswordField } from '../components/FormField'
import { onRovingKeyDown } from '../components/rovingKeys'
import SetupSteps from '../components/SetupSteps'
import SidePanel from '../components/SidePanel'
import { SkeletonRows } from '../components/Skeleton'
import Toast from '../components/Toast'
import { useDocumentTitle } from '../components/useDocumentTitle'
import { historyApi } from '../historyClient'
import type { AppRoute } from '../types'

type PeopleScreenProps = {
  // The signed-in admin's own account changed (a new name for the sidebar).
  onAccountChanged?: (user: PublicUser) => void
  onNavigate: (route: AppRoute) => void
  onSignOut?: () => void
  user: PublicUser
}

type Panel = { kind: 'add' } | { kind: 'edit'; person: PublicUser }

const roleLabel = (person: PublicUser) => (
  person.role === 'trainer' ? (person.admin ? 'Trainer (admin)' : 'Trainer') : 'Trainee'
)

// Admin trainers add trainers and trainees, edit names, reset passwords and
// switch accounts off. Accounts are never deleted, so past runs keep their
// names. On a new host the first steps show until the first lesson has run.
function PeopleScreen({ onAccountChanged, onNavigate, onSignOut, user }: PeopleScreenProps) {
  const [users, setUsers] = useState<PublicUser[] | null>(null)
  const [firstSignInChange, setFirstSignInChange] = useState(false)
  // Whether any run has been saved: the first steps end with the first lesson.
  const [hasRuns, setHasRuns] = useState<boolean | null>(null)
  // A confirmation; a new one replaces the last, and any next action clears it (M7).
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const [error, setError] = useState('')
  const [panel, setPanel] = useState<Panel | null>(null)
  // Switching an account off asks first; switching it on does not.
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)

  useDocumentTitle('People')

  const say = (text: string) => setToast((current) => ({ id: (current?.id ?? 0) + 1, text }))
  const clearToast = useCallback(() => setToast(null), [])
  const closePanel = useCallback(() => setPanel(null), [])
  const openPanel = (next: Panel) => {
    setToast(null)
    setPanel(next)
  }

  const refresh = useCallback(() => {
    void authApi.listUsers()
      .then((result) => {
        setUsers(result.users)
        setFirstSignInChange(result.firstSignInChange === true)
      })
      .catch((listError: Error) => setError(listError.message))
  }, [])

  useEffect(refresh, [refresh])

  useEffect(() => {
    void historyApi.runs().then((result) => setHasRuns(result.runs.length > 0)).catch(() => setHasRuns(true))
  }, [])

  const saved = (person: PublicUser, text: string) => {
    setError('')
    say(text)
    setPanel(null)
    refresh()

    if (person.id === user.id) {
      onAccountChanged?.(person)
    }
  }

  const setDisabled = (person: PublicUser, disabled: boolean) => {
    setToast(null)
    void authApi.updateUser(person.id, { disabled })
      .then((result) => saved(result.user, `${person.name} switched ${disabled ? 'off' : 'on'}.`))
      .catch((switchError: Error) => setError(switchError.message))
  }

  const hasTrainee = users?.some((person) => person.role === 'trainee') ?? false
  const showSteps = users !== null && hasRuns === false

  return (
    <AppShell
      actions={<button type="button" className="is-primary" onClick={() => openPanel({ kind: 'add' })}>Add person</button>}
      active="people"
      onNavigate={onNavigate}
      onSignOut={onSignOut}
      pageClassName="people-page"
      title="People"
      user={user}
    >
      {error && <p className="trainer-console-notice is-warning" role="alert">{error}</p>}
      {toast && <Toast key={toast.id} message={toast.text} onClose={clearToast} />}

      {showSteps && (
        <SetupSteps
          action={hasTrainee && <button type="button" className="is-primary" onClick={() => onNavigate('/ios/modules')}>Go to Console</button>}
          current={hasTrainee ? 3 : 2}
        />
      )}

      {panel?.kind === 'add' && (
        <SidePanel onClose={closePanel} title="Add person">
          <AddPersonForm
            firstSignInChange={firstSignInChange}
            onAdded={(person) => saved(person, `${person.name} added. Give them their username and password.`)}
            onCancel={closePanel}
          />
        </SidePanel>
      )}

      {panel?.kind === 'edit' && (
        <SidePanel onClose={closePanel} title={panel.person.name}>
          <EditPersonForm
            firstSignInChange={firstSignInChange}
            isSelf={panel.person.id === user.id}
            onCancel={closePanel}
            onSaved={(person) => saved(person, `${person.name} saved.`)}
            onSwitch={(disabled) => {
              const person = panel.person

              if (!disabled) {
                setDisabled(person, false)
                return
              }

              setConfirmRequest({
                confirmLabel: 'Switch off',
                onConfirm: () => setDisabled(person, true),
                text: `${person.name} can no longer sign in. Their past runs stay.`,
                title: `Switch off ${person.name}?`,
              })
            }}
            person={panel.person}
          />
        </SidePanel>
      )}

      <section aria-label="Accounts" className="people-list">
        {!users ? <SkeletonRows columns={4} rows={3} /> : (
          <table className="people-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Username</th>
                <th>Role</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {users.map((person) => (
                <tr key={person.id} className={person.disabled ? 'is-disabled' : undefined}>
                  <td>{person.name}{person.disabled && <small className="people-off"> · switched off</small>}</td>
                  <td>{person.id}</td>
                  <td>{roleLabel(person)}</td>
                  <td className="people-actions">
                    <button type="button" onClick={() => openPanel({ kind: 'edit', person })}>Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {confirmRequest && <ConfirmDialog onCancel={() => setConfirmRequest(null)} request={confirmRequest} />}
    </AppShell>
  )
}

function AdminSwitch({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="side-panel-switch">
      <input checked={checked} onChange={(event) => onChange(event.target.checked)} type="checkbox" />
      <span>
        <strong>Admin</strong>
        <small>Can add people and reset passwords.</small>
      </span>
    </label>
  )
}

function AddPersonForm({ firstSignInChange, onAdded, onCancel }: { firstSignInChange: boolean; onAdded: (person: PublicUser) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ admin: false, name: '', password: '', role: 'trainee' as UserRole, username: '' })
  const [error, setError] = useState('')

  const submit = (event: FormEvent) => {
    event.preventDefault()

    const problem = getDisplayNameProblem(form.name) ?? getUsernameProblem(form.username) ?? getPasswordProblem(form.password)

    if (problem) {
      setError(problem)
      return
    }

    setError('')
    void authApi.createUser({ ...form, admin: form.role === 'trainer' && form.admin })
      .then((result) => onAdded(result.user))
      .catch((addError: Error) => setError(addError.message))
  }

  return (
    <form className="side-panel-form" noValidate onSubmit={submit}>
      <div
        aria-label="Role"
        className="segmented"
        onKeyDown={(event) => onRovingKeyDown(event, ['trainee', 'trainer'] as const, form.role, (role) => setForm({ ...form, role }))}
        role="radiogroup"
      >
        {(['trainee', 'trainer'] as const).map((role) => (
          <button
            aria-checked={form.role === role}
            className={form.role === role ? 'is-active' : undefined}
            key={role}
            onClick={() => setForm({ ...form, role })}
            role="radio"
            tabIndex={form.role === role ? 0 : -1}
            type="button"
          >
            {role === 'trainee' ? 'Trainee' : 'Trainer'}
          </button>
        ))}
      </div>
      <FormField data-autofocus label="Full name" onChange={(name) => setForm({ ...form, name })} value={form.name} />
      <FormField autoCapitalize="none" label="Username" onChange={(username) => setForm({ ...form, username })} spellCheck={false} value={form.username} />
      <PasswordField
        autoComplete="new-password"
        hint={`${PASSWORD_MIN_LENGTH} characters or more`}
        label="Password"
        onChange={(password) => setForm({ ...form, password })}
        value={form.password}
      />
      <p className="form-note">{firstSignInChange ? 'They choose their own at the first sign-in.' : 'Give it to them in person.'}</p>
      {form.role === 'trainer' && <AdminSwitch checked={form.admin} onChange={(admin) => setForm({ ...form, admin })} />}
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="form-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="is-primary">Add person</button>
      </footer>
    </form>
  )
}

// One account: its name, admin rights and a new password in one save;
// switching it off or on below. Your own password is changed from the
// sidebar, with your current one.
function EditPersonForm({ firstSignInChange, isSelf, onCancel, onSaved, onSwitch, person }: {
  firstSignInChange: boolean
  isSelf: boolean
  onCancel: () => void
  onSaved: (person: PublicUser) => void
  onSwitch: (disabled: boolean) => void
  person: PublicUser
}) {
  const [name, setName] = useState(person.name)
  const [admin, setAdmin] = useState(person.admin)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState('')

  const submit = (event: FormEvent) => {
    event.preventDefault()

    const changes: { admin?: boolean; name?: string; password?: string } = {
      ...(name.trim() !== person.name ? { name } : {}),
      ...(admin !== person.admin ? { admin } : {}),
      ...(password || again ? { password } : {}),
    }
    const problem = (changes.name === undefined ? null : getDisplayNameProblem(name))
      ?? (changes.password === undefined ? null : getPasswordProblem(password) ?? (password === again ? null : 'The two passwords do not match.'))

    if (problem) {
      setError(problem)
      return
    }

    if (Object.keys(changes).length === 0) {
      onCancel()
      return
    }

    setError('')
    void authApi.updateUser(person.id, changes)
      .then((result) => onSaved(result.user))
      .catch((saveError: Error) => setError(saveError.message))
  }

  return (
    <form className="side-panel-form" noValidate onSubmit={submit}>
      <p className="side-panel-lead">{person.id} · {roleLabel(person)}{person.disabled ? ' · switched off' : ''}</p>
      <FormField data-autofocus label="Full name" onChange={setName} value={name} />
      {person.role === 'trainer' && !isSelf && <AdminSwitch checked={admin} onChange={setAdmin} />}
      {!isSelf && (
        <>
          <PasswordField autoComplete="new-password" hint="Leave empty to keep it" label="New password" onChange={setPassword} value={password} />
          <PasswordField autoComplete="new-password" label="New password again" onChange={setAgain} toggle={false} value={again} />
          {(password || again) && (
            <p className="form-note">
              {firstSignInChange ? 'They are signed out and choose their own at the next sign-in.' : 'They are signed out everywhere.'}
            </p>
          )}
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="form-actions">
        {!isSelf && (
          <button
            className={person.disabled ? undefined : 'is-danger-quiet'}
            onClick={() => onSwitch(!person.disabled)}
            type="button"
          >
            {person.disabled ? 'Switch on' : 'Switch off'}
          </button>
        )}
        <span className="form-actions-gap" />
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="is-primary">Save</button>
      </footer>
    </form>
  )
}

export default PeopleScreen

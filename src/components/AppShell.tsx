import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import type { PublicUser } from '../accounts'
import sbsTransitLogo from '../assets/sbs-transit-logo.png'
import { authApi } from '../authClient'
import type { AppRoute } from '../types'
import ChangePasswordForm from './ChangePasswordForm'
import SidePanel from './SidePanel'
import Toast from './Toast'

export type AppShellSection = 'console' | 'history' | 'progress' | 'people' | 'session'

type AppShellProps = {
  // Buttons on the right of the page title.
  actions?: ReactNode
  active: AppShellSection
  children: ReactNode
  onNavigate: (route: AppRoute) => void
  // No training server: no history or progress pages to move to.
  offline?: boolean
  onSignOut?: () => void
  // The page's own class, for its styles (print rules use history-page).
  pageClassName?: string
  subtitle?: ReactNode
  title: string
  // Null without accounts (no training server).
  user: PublicUser | null
}

type NavItem = { route: AppRoute; section: AppShellSection; label: string }

// The frame around every trainer page (and a trainee's own runs and
// progress): a sidebar to move between pages, and the page's title and main
// actions. The SCADA monitors never use it.
function AppShell({ actions, active, children, offline, onNavigate, onSignOut, pageClassName, subtitle, title, user }: AppShellProps) {
  const isTrainer = !user || user.role === 'trainer'
  const items: NavItem[] = isTrainer
    ? [
        { label: 'Console', route: '/ios/modules', section: 'console' },
        ...(user ? [
          { label: 'History', route: '/history', section: 'history' } as NavItem,
          { label: 'Progress', route: '/progress', section: 'progress' } as NavItem,
        ] : []),
        ...(user?.admin ? [{ label: 'People', route: '/admin', section: 'people' } as NavItem] : []),
      ]
    : [
        { label: 'My session', route: '/session/join', section: 'session' },
        ...(offline ? [] : [
          { label: 'My runs', route: '/history', section: 'history' } as NavItem,
          { label: 'My progress', route: '/progress', section: 'progress' } as NavItem,
        ]),
      ]
  // Everyone signed in changes their own password here (R18).
  const [changingPassword, setChangingPassword] = useState(false)
  const [changed, setChanged] = useState(false)
  const closePasswordPanel = useCallback(() => setChangingPassword(false), [])
  const clearChanged = useCallback(() => setChanged(false), [])

  return (
    <div className="app-shell">
      <aside className="app-shell-sidebar">
        <div className="app-shell-brand">
          <img src={sbsTransitLogo} alt="SBS Transit" />
          <span>OCC Training Simulator</span>
        </div>
        <nav aria-label="Pages">
          {items.map((item) => (
            <button
              aria-current={item.section === active ? 'page' : undefined}
              className={item.section === active ? 'is-active' : undefined}
              key={item.section}
              onClick={() => onNavigate(item.route)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="app-shell-user">
          <span className="app-shell-user-name">{user?.name ?? 'Local session'}</span>
          {user && (
            <button type="button" onClick={() => {
              setChanged(false)
              setChangingPassword(true)
            }}>
              Change password
            </button>
          )}
          {user && onSignOut
            ? <button type="button" onClick={onSignOut}>Sign out</button>
            : <button type="button" onClick={() => onNavigate('/')}>Exit</button>}
          {/* The build the app and server share (scripts/build-host.mjs). */}
          <small className="app-shell-build" data-testid="app-build">Build {__APP_BUILD__}</small>
        </div>
      </aside>
      <main className={`app-shell-main ${pageClassName ?? ''}`}>
        <header className="app-shell-header">
          <div>
            <h1>{title}</h1>
            {subtitle && <p>{subtitle}</p>}
          </div>
          {actions && <div className="app-shell-actions">{actions}</div>}
        </header>
        {children}
        {changingPassword && (
          <SidePanel onClose={closePasswordPanel} title="Change password">
            <ChangePasswordForm
              aside={<button type="button" onClick={closePasswordPanel}>Cancel</button>}
              className="side-panel-form"
              onChange={(currentPassword, newPassword) => authApi.changePassword(currentPassword, newPassword)}
              onDone={() => {
                setChangingPassword(false)
                setChanged(true)
              }}
            />
          </SidePanel>
        )}
        {changed && <Toast message="Password changed." onClose={clearChanged} />}
      </main>
    </div>
  )
}

export default AppShell

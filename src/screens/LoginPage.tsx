import sbsTransitLogo from '../assets/sbs-transit-logo.png'
import { useDocumentTitle } from '../components/useDocumentTitle'
import type { AppRoute } from '../types'

// Only without a training server (VITE_OCC_API_BASE=disabled): there are no
// accounts, so the person picks the side they are on. With a server, "/"
// goes straight to the signed-in person's own page (App.tsx).
function LoginPage({ onNavigate }: { onNavigate: (route: AppRoute) => void }) {
  useDocumentTitle('')

  return (
    <main className="auth-page">
      <section aria-labelledby="start-title" className="auth-column">
        <div className="auth-brand">
          <img src={sbsTransitLogo} alt="SBS Transit" />
          <p>OCC Training Simulator · North East Line</p>
        </div>
        <h1 id="start-title">No training server</h1>
        <div className="form-actions is-start">
          <button className="auth-primary" onClick={() => onNavigate('/ios/modules')} type="button">Trainer Console</button>
          <button className="auth-quiet" onClick={() => onNavigate('/session/join')} type="button">Trainee</button>
        </div>
      </section>
    </main>
  )
}

export default LoginPage

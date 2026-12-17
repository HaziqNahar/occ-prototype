import { useCallback, useEffect, useState } from 'react'
import type { PublicUser } from './accounts'
import { AUTH_TOKEN_KEY, authApi, AuthRequestError, onSignInRejected, readAuthToken, writeAuthToken } from './authClient'
import { getOccBackendBaseUrl } from './backendClient'

// Who is signed in to this browser. Every window follows the same sign-in:
// signing in or out in one window updates the others.

export type AuthState =
  | { status: 'loading' }
  // No backend configured (VITE_OCC_API_BASE=disabled): pages run without accounts.
  | { status: 'local' }
  | { status: 'needs-setup' }
  | { message?: string; status: 'signed-out' }
  | { status: 'signed-in'; token: string; user: PublicUser }
  | { status: 'unreachable' }

// Written when this browser's account changes (its password), so the other
// windows reload it.
const ACCOUNT_CHANGED_KEY = 'occ.auth.changed.v1'

async function loadAuthState(): Promise<AuthState> {
  if (getOccBackendBaseUrl() === null) {
    return { status: 'local' }
  }

  const token = readAuthToken()

  try {
    if (token) {
      try {
        return { status: 'signed-in', token, user: (await authApi.me(token)).user }
      } catch (error) {
        if (!(error instanceof AuthRequestError) || error.status !== 401) {
          throw error
        }

        writeAuthToken(null)
      }
    }

    return (await authApi.getStatus()).needsSetup ? { status: 'needs-setup' } : { status: 'signed-out' }
  } catch {
    return { status: 'unreachable' }
  }
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({ status: 'loading' })

  const reload = useCallback(() => {
    void loadAuthState().then(setState)
  }, [])

  useEffect(() => {
    reload()

    const handleStorage = (event: StorageEvent) => {
      if (event.key === AUTH_TOKEN_KEY || event.key === ACCOUNT_CHANGED_KEY || event.key === null) {
        reload()
      }
    }

    window.addEventListener('storage', handleStorage)

    return () => window.removeEventListener('storage', handleStorage)
  }, [reload])

  const signIn = useCallback(async (username: string, password: string) => {
    const result = await authApi.signIn(username, password)

    writeAuthToken(result.token)
    setState({ status: 'signed-in', token: result.token, user: result.user })

    return result.user
  }, [])

  const setup = useCallback(async (account: { name: string; password: string; username: string }) => {
    const result = await authApi.setup(account)

    writeAuthToken(result.token)
    setState({ status: 'signed-in', token: result.token, user: result.user })

    return result.user
  }, [])

  // Your own password; the account comes back without the first sign-in mark.
  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    const result = await authApi.changePassword(currentPassword, newPassword)
    const token = readAuthToken()

    if (token) {
      setState({ status: 'signed-in', token, user: result.user })
    }

    // The other windows of this browser keep the same sign-in: tell them the
    // account changed (they may be waiting on a first sign-in change).
    try {
      localStorage.setItem(ACCOUNT_CHANGED_KEY, String(Date.now()))
    } catch {
      // Without storage the other windows catch up when reloaded.
    }

    return result.user
  }, [])

  // A name changed on People: the sidebar shows it at once.
  const updateUser = useCallback((user: PublicUser) => {
    setState((current) => (current.status === 'signed-in' && current.user.id === user.id ? { ...current, user } : current))
  }, [])

  const signOut = useCallback(async () => {
    const token = readAuthToken()

    writeAuthToken(null)
    setState({ status: 'signed-out' })

    if (token) {
      await authApi.signOut(token).catch(() => undefined)
    }
  }, [])

  // The server no longer accepts this sign-in (expired, password reset, account switched off).
  const handleSignedOut = useCallback((message = 'Your sign-in has ended. Please sign in again.') => {
    writeAuthToken(null)
    setState({ message, status: 'signed-out' })
  }, [])

  useEffect(() => {
    onSignInRejected(() => handleSignedOut())

    return () => onSignInRejected(null)
  }, [handleSignedOut])

  return { changePassword, handleSignedOut, reload, setup, signIn, signOut, state, updateUser }
}

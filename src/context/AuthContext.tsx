import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react'
import type { User } from '../types'
import { get, post, setAuthToken, setOnUnauthorized } from '../utils/api'

interface Notification {
  id: number
  title: string
  message: string
  type: string
  is_read: boolean
  priority: string
  created_at: string
}

interface AuthConfig {
  demo_mode: boolean
  google_client_id: string | null
  needs_setup: boolean
}

interface AuthContextType {
  user: User | null
  token: string | null
  demoMode: boolean
  googleClientId: string | null
  needsSetup: boolean
  login: (token: string, user: User) => void
  logout: () => void
  updateUser: (user: User) => void
  notifications: Notification[]
  unreadCount: number
  setNotifications: (notifications: Notification[]) => void
  markNotificationRead: (id: number) => void
  refreshNotifications: () => Promise<void>
  refreshConfig: () => Promise<void>
  isAuthenticated: boolean
  isLoading: boolean
  isLocked: boolean
  lockStation: () => void
  unlockStation: (passwordOrPin: string) => Promise<{ success: boolean; error?: string }>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [demoMode, setDemoMode] = useState(false)
  const [googleClientId, setGoogleClientId] = useState<string | null>(null)
  const [needsSetup, setNeedsSetup] = useState(false)
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isLocked, setIsLocked] = useState(false)

  const clearLegacyStorage = useCallback(() => {
    try {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      localStorage.removeItem('station_locked')
      sessionStorage.removeItem('token')
      sessionStorage.removeItem('user')
      localStorage.removeItem('hauzral_held_sales')
      localStorage.removeItem('hauzral_saved_username')
    } catch {
      // ignore storage errors
    }
  }, [])

  const logout = useCallback(() => {
    void post('/auth/logout', {}).catch(() => {})
    setAuthToken(null)
    clearLegacyStorage()
    setToken(null)
    setUser(null)
    setIsLocked(false)
    setNotifications([])
  }, [clearLegacyStorage])

  useEffect(() => {
    setOnUnauthorized(() => {
      setToken(null)
      setUser(null)
      setIsLocked(false)
      setNotifications([])
    })
    return () => setOnUnauthorized(null)
  }, [])

  const fetchConfig = useCallback(async () => {
    try {
      const cfg = await get<AuthConfig>('/auth/config')
      setDemoMode(!!cfg?.demo_mode)
      setGoogleClientId(cfg?.google_client_id || null)
      setNeedsSetup(!!cfg?.needs_setup)
    } catch {
      setDemoMode(false)
      setGoogleClientId(null)
      setNeedsSetup(false)
    }
  }, [])

  const fetchNotifications = useCallback(async () => {
    try {
      const res = await get<{ notifications?: Notification[] }>('/notifications?limit=25')
      if (res && Array.isArray(res.notifications)) {
        setNotifications(res.notifications)
      }
    } catch {
      // silent
    }
  }, [])

  useEffect(() => {
    clearLegacyStorage()
    fetchConfig().finally(() => setIsLoading(false))
  }, [clearLegacyStorage, fetchConfig])

  const login = useCallback((newToken: string, newUser: User) => {
    setAuthToken(newToken)
    setToken(newToken)
    setUser(newUser)
    setIsLocked(false)
    fetchNotifications()
  }, [fetchNotifications])

  const lockStation = useCallback(() => {
    setIsLocked(true)
    void post('/auth/lock', {}).catch(() => logout())
  }, [logout])

  const unlockStation = useCallback(async (passwordOrPin: string) => {
    if (!user) return { success: false, error: 'No active session' }
    try {
      const res = await post<{ token?: string; user?: User; error?: string }>('/auth/unlock', {
        user_id: user.id,
        password: passwordOrPin,
      })
      if (res && res.token && res.user) {
        setAuthToken(res.token)
        setToken(res.token)
        setUser(res.user)
        setIsLocked(false)
        return { success: true }
      }
      return { success: false, error: res?.error || 'Invalid credentials' }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to unlock station' }
    }
  }, [user])

  const updateUser = useCallback((updatedUser: User) => {
    setUser(updatedUser)
  }, [])

  const markNotificationRead = useCallback((id: number) => {
    setNotifications(prev =>
      prev.map(n => (n.id === id ? { ...n, is_read: true } : n))
    )
  }, [])

  const unreadCount = notifications.filter(n => !n.is_read).length

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        demoMode,
        googleClientId,
        needsSetup,
        login,
        logout,
        updateUser,
        notifications,
        unreadCount,
        setNotifications,
        markNotificationRead,
        refreshNotifications: fetchNotifications,
        refreshConfig: fetchConfig,
        isAuthenticated: !!token && !!user,
        isLoading,
        isLocked,
        lockStation,
        unlockStation,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}

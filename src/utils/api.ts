const BASE_URL = import.meta.env.VITE_API_URL || '/api'

const AUTH_ENDPOINTS_NO_REDIRECT = [
  '/auth/login',
  '/auth/unlock',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/google',
  '/auth/config',
]

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem('token')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }

  const response = await fetch(`${BASE_URL}${url}`, {
    ...options,
    headers,
  })

  if (response.status === 401) {
    const errorData = await response.json().catch(() => ({} as Record<string, string>))
    const message = errorData.error || errorData.message || 'Invalid credentials or session expired'
    const isAuthAction = AUTH_ENDPOINTS_NO_REDIRECT.some((path) => url.startsWith(path))

    if (!isAuthAction) {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      localStorage.removeItem('station_locked')
      if (window.location.pathname !== '/login') {
        window.location.href = '/login'
      }
    }

    throw new Error(message)
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({} as Record<string, string>))
    throw new Error(errorData.error || errorData.message || `Request failed (HTTP ${response.status})`)
  }

  return response.json()
}

export async function get<T>(url: string): Promise<T> {
  return request<T>(url, { method: 'GET' })
}

export async function post<T>(url: string, data?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    body: data ? JSON.stringify(data) : undefined,
  })
}

export async function put<T>(url: string, data?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'PUT',
    body: data ? JSON.stringify(data) : undefined,
  })
}

export async function del<T>(url: string): Promise<T> {
  return request<T>(url, { method: 'DELETE' })
}

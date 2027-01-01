const BASE_URL = import.meta.env.VITE_API_URL || '/api'

let inMemoryToken: string | null = null
let onUnauthorizedCallback: (() => void) | null = null

export function setAuthToken(token: string | null): void {
  inMemoryToken = token
}

export function getAuthToken(): string | null {
  return inMemoryToken
}

export function setOnUnauthorized(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb
}

const PUBLIC_AUTH_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/config',
  '/auth/google',
  '/auth/forgot-password',
  '/auth/reset-password',
])

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = inMemoryToken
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
    const pathname = url.split('?')[0]
    const errorData = await response.json().catch(() => ({}))
    const message = errorData.message || errorData.error || (pathname === '/auth/login' ? 'Invalid username or password' : 'Session expired. Please sign in again.')

    if (!PUBLIC_AUTH_PATHS.has(pathname) && pathname !== '/auth/unlock' && token) {
      inMemoryToken = null
      onUnauthorizedCallback?.()
    }
    throw new Error(message)
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    const err = new Error(errorData.message || errorData.error || `Request failed (${response.status})`) as Error & {status?:number}
    err.status=response.status
    throw err
  }

  return response.json()
}

export async function get<T>(url: string): Promise<T> {
  return request<T>(url, { method: 'GET' })
}

export async function post<T>(url: string, data?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    body: data !== undefined ? JSON.stringify(data) : undefined,
  })
}

export async function put<T>(url: string, data?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'PUT',
    body: data !== undefined ? JSON.stringify(data) : undefined,
  })
}

export async function del<T>(url: string): Promise<T> {
  return request<T>(url, { method: 'DELETE' })
}

export async function downloadFile(url: string, filename: string): Promise<void> {
  const headers: Record<string, string> = {}
  if (inMemoryToken) {
    headers['Authorization'] = `Bearer ${inMemoryToken}`
  }
  const response = await fetch(`${BASE_URL}${url}`, { method: 'GET', headers })
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    throw new Error(errorData.message || errorData.error || `Download failed (${response.status})`)
  }
  const blob = await response.blob()
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(objectUrl)
}

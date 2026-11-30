export type Account = { email: string; subscribed: boolean; demo: boolean }
export type SandboxProfile = { id: string; label: string }
export type SandboxLimits = {
  vcpus: number
  memory_mib: number
  active_per_account: number
  stored_per_account: number
  min_ttl_hours: number
  max_ttl_hours: number
  default_ttl_hours: number
}
export type ComputeTier = {
  id: string
  label: string
  description: string
  vcpus: number
  memory_mib: number
}
export type SandboxConfig = {
  demo: boolean
  registration_code_required?: boolean
  profiles: SandboxProfile[]
  can_stop: boolean
  sandbox_limits: SandboxLimits
  compute_tiers?: ComputeTier[]
}
export type Sandbox = {
  id: string
  label: string
  state: string
  expires: number
  profile: string
  on_timeout: 'stop' | 'delete'
  last_activity?: number
  idle_timeout_seconds?: number
}
export type Output = { stdout: string; stderr: string; exit_code: number | null }
export type SecretSummary = {
  name: string
  configured: boolean
  hint: string | null
  updated: number | null
}
export type McpServer = {
  id: string
  name: string
  url: string
  enabled: boolean
  updated: number
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new ApiError(data?.error ?? `Request failed (${response.status})`, response.status)
  }
  return response.headers.get('content-type')?.includes('application/json')
    ? response.json()
    : (undefined as T)
}

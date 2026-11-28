import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowUpRight,
  Box,
  ChevronRight,
  CircleHelp,
  CreditCard,
  LogOut,
  Plus,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'

type Account = { email: string; subscribed: boolean; demo: boolean }
type Sandbox = { id: string; label: string; state: string; expires: number }
type Output = { stdout: string; stderr: string; exit_code: number | null }

class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function fetchAccount(): Promise<Account | null> {
  try {
    return await api<Account>('/account')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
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
  return response.status === 204 ? (undefined as T) : response.json()
}

export const Route = createFileRoute('/')({ component: Dashboard })

function Dashboard() {
  const queryClient = useQueryClient()
  const profile = useQuery({
    queryKey: ['account'],
    queryFn: fetchAccount,
    refetchInterval: (query) => (query.state.data ? 4000 : false),
  })
  const config = useQuery({
    queryKey: ['config'],
    queryFn: () => api<{ demo: boolean }>('/config'),
  })
  const account = profile.data
  const demo = config.data?.demo
  const loading = profile.isPending || config.isPending
  const sandboxKey = ['sandboxes', account?.email]
  const inventory = useQuery({
    queryKey: sandboxKey,
    queryFn: () => api<Sandbox[]>('/sandboxes'),
    enabled: Boolean(account),
    refetchInterval: 4000,
  })
  const sandboxes = inventory.data ?? []
  const [register, setRegister] = useState(false)
  const [tab, setTab] = useState<'sandboxes' | 'billing' | 'connect'>('sandboxes')
  const [selectedId, setSelectedId] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const mutation = useMutation({ mutationFn: (action: () => Promise<void>) => action() })
  const busy = mutation.isPending
  const error = (mutation.error ?? profile.error ?? config.error ?? inventory.error)?.message
  const [notice, setNotice] = useState('')
  const selected = sandboxes.find((sandbox) => sandbox.id === selectedId)

  useEffect(() => {
    const billing = new URLSearchParams(window.location.search).get('billing')
    if (billing) {
      setTab('billing')
      setNotice(
        billing === 'success'
          ? 'Checkout completed. Subscription status updates after Stripe confirms it.'
          : 'Checkout canceled.',
      )
    }
  }, [])

  function perform(action: () => Promise<void>) {
    mutation.mutate(action)
  }

  function fields(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    return Object.fromEntries(new FormData(event.currentTarget))
  }

  const changeTab = (next: typeof tab) => {
    setTab(next)
    mutation.reset()
  }

  if (loading)
    return (
      <main className="auth">
        <p>Loading your workspace…</p>
      </main>
    )
  if (!account)
    return (
      <main className="auth">
        <div className="auth-brand">
          <Brand />
          <p>On-demand compute powered by NVIDIA OpenShell.</p>
        </div>
        <section className="panel auth-panel">
          <h1>{register ? 'Create your account' : 'Sign in to Sandbox Cloud'}</h1>
          {demo && (
            <p className="notice">
              Demo mode uses simulated sandboxes. You can create an account and try the console
              without a payment.
            </p>
          )}
          <form
            onSubmit={(event) => {
              const body = fields(event)
              void perform(async () => {
                await api(register ? '/register' : '/login', 'POST', body)
                await queryClient.cancelQueries({ queryKey: ['account'] })
                await queryClient.invalidateQueries({ queryKey: ['account'] })
              })
            }}
          >
            <label>
              Email
              <input name="email" type="email" autoComplete="email" required />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                minLength={register ? 12 : undefined}
                required
              />
            </label>
            {register && !demo && (
              <label>
                Registration code
                <input name="code" required />
              </label>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {register ? 'Create account' : 'Sign in'}
            </button>
          </form>
          <button
            className="text-button"
            onClick={() => {
              setRegister(!register)
              mutation.reset()
            }}
          >
            {register ? 'Already have an account? Sign in' : 'New here? Create an account'}
          </button>
        </section>
      </main>
    )

  return (
    <div className="layout">
      <aside>
        <Brand />
        <nav aria-label="Workspace">
          <button
            className={tab === 'sandboxes' ? 'active' : ''}
            onClick={() => changeTab('sandboxes')}
          >
            <Box size={18} />
            Sandboxes
          </button>
          <button
            className={tab === 'billing' ? 'active' : ''}
            onClick={() => changeTab('billing')}
          >
            <CreditCard size={18} />
            Billing
          </button>
          <button
            className={tab === 'connect' ? 'active' : ''}
            onClick={() => changeTab('connect')}
          >
            <CircleHelp size={18} />
            Connection guide
          </button>
        </nav>
        <footer>
          <span title={account.email}>{account.email}</span>
          <button
            aria-label="Sign out"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await api('/logout', 'POST')
                setRegister(false)
                await queryClient.cancelQueries({ queryKey: ['account'] })
                queryClient.setQueryData(['account'], null)
                queryClient.removeQueries({ queryKey: ['sandboxes'] })
                setSelectedId('')
                setHistory([])
                setNotice('')
                setTab('sandboxes')
              })
            }
          >
            <LogOut size={16} />
          </button>
        </footer>
      </aside>
      <main className="content">
        <div className="crumb">
          Workspace <ChevronRight size={14} />{' '}
          {tab === 'connect' ? 'Connection guide' : tab === 'billing' ? 'Billing' : 'Sandboxes'}
          {account.demo && <span className="demo">Demo mode</span>}
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {tab === 'sandboxes' && (
          <>
            <header>
              <h1>Sandboxes</h1>
              <p>Launch isolated environments and run commands from your browser.</p>
            </header>
            <section className="panel create">
              <div>
                <h2>New sandbox</h2>
                <p>1 vCPU · 512 MiB RAM · Expires after 1 hour</p>
              </div>
              <form
                onSubmit={(event) => {
                  const form = event.currentTarget
                  const body = fields(event)
                  void perform(async () => {
                    const sandbox = await api<Sandbox>('/sandboxes', 'POST', body)
                    await queryClient.cancelQueries({ queryKey: sandboxKey })
                    queryClient.setQueryData<Sandbox[]>(sandboxKey, (current) => [
                      sandbox,
                      ...(current ?? []).filter((item) => item.id !== sandbox.id),
                    ])
                    void queryClient.invalidateQueries({ queryKey: sandboxKey })
                    setSelectedId(sandbox.id)
                    setHistory([])
                    form.reset()
                  })
                }}
              >
                <input
                  name="label"
                  aria-label="Sandbox name"
                  placeholder="Sandbox name"
                  maxLength={40}
                  required
                />
                <button className="primary" disabled={busy || !account.subscribed}>
                  <Plus size={16} />
                  Launch
                </button>
              </form>
            </section>
            {!account.subscribed && (
              <p className="notice">
                An active subscription is required to launch a sandbox.{' '}
                <button className="text-button" onClick={() => changeTab('billing')}>
                  Open billing
                </button>
              </p>
            )}
            <section className="panel listing">
              <div className="list-heading">
                <h2>Your sandboxes</h2>
                <span>{sandboxes.length} / 2</span>
              </div>
              {sandboxes.length === 0 ? (
                <div className="empty">
                  <Box size={25} />
                  <strong>No sandboxes yet</strong>
                  <p>Enter a name and launch your first sandbox.</p>
                </div>
              ) : (
                sandboxes.map((sandbox) => (
                  <div className="sandbox" key={sandbox.id}>
                    <div className="sandbox-icon">
                      <Box size={18} />
                    </div>
                    <div>
                      <strong>{sandbox.label}</strong>
                      <small>
                        Expires{' '}
                        {new Date(sandbox.expires * 1000).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </small>
                    </div>
                    <span className={'status ' + sandbox.state}>{sandbox.state}</span>
                    <button
                      className="secondary"
                      disabled={busy || sandbox.state !== 'ready' || !account.subscribed}
                      onClick={() => {
                        if (selectedId !== sandbox.id) setHistory([])
                        setSelectedId(sandbox.id)
                      }}
                    >
                      Connect <ArrowUpRight size={14} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`Delete ${sandbox.label}`}
                      disabled={busy || sandbox.state === 'deleting'}
                      onClick={() => {
                        if (!window.confirm(`Delete ${sandbox.label} and its files?`)) return
                        void perform(async () => {
                          await api('/sandboxes/' + sandbox.id, 'DELETE')
                          await queryClient.cancelQueries({ queryKey: sandboxKey })
                          queryClient.setQueryData<Sandbox[]>(sandboxKey, (current) =>
                            account.demo
                              ? (current ?? []).filter((item) => item.id !== sandbox.id)
                              : (current ?? []).map((item) =>
                                  item.id === sandbox.id ? { ...item, state: 'deleting' } : item,
                                ),
                          )
                          void queryClient.invalidateQueries({ queryKey: sandboxKey })
                          if (selectedId === sandbox.id) {
                            setSelectedId('')
                            setHistory([])
                          }
                        })
                      }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))
              )}
            </section>
            {selected && (
              <section className="console" aria-label="Command console">
                <h2>
                  <SquareTerminal size={18} />
                  {selected.label}
                </h2>
                <pre aria-live="polite">
                  {history.length
                    ? history.join('\n\n')
                    : selected.state === 'ready'
                      ? 'Try pwd or ls. Each command opens a separate shell.'
                      : 'Waiting for the sandbox to become ready.'}
                </pre>
                <form
                  onSubmit={(event) => {
                    const form = event.currentTarget
                    const body = fields(event)
                    void perform(async () => {
                      const output = await api<Output>(
                        `/sandboxes/${selected.id}/exec`,
                        'POST',
                        body,
                      )
                      setHistory((previous) => [
                        ...previous.slice(-19),
                        [
                          `$ ${body.command}`,
                          output.stdout,
                          output.stderr,
                          `[exit ${output.exit_code ?? 'unknown'}]`,
                        ]
                          .filter(Boolean)
                          .join('\n'),
                      ])
                      form.reset()
                    })
                  }}
                >
                  <input
                    name="command"
                    aria-label="Shell command"
                    placeholder="Enter a command"
                    maxLength={4096}
                    required
                  />
                  <button
                    className="primary"
                    disabled={busy || selected.state !== 'ready' || !account.subscribed}
                  >
                    {busy ? 'Working…' : 'Run'}
                  </button>
                </form>
              </section>
            )}
          </>
        )}
        {tab === 'billing' && (
          <>
            <header>
              <h1>Billing</h1>
              <p>Manage your sandbox subscription and payment details.</p>
            </header>
            {notice && (
              <p className="notice" role="status">
                {notice}
              </p>
            )}
            <section className="panel details">
              <h2>Sandbox subscription</h2>
              <p>
                {account.demo
                  ? 'Demo access is active. Stripe is disabled in this mode.'
                  : account.subscribed
                    ? 'Your subscription is active.'
                    : 'There is no active subscription on this account.'}
              </p>
              {!account.demo && (
                <div className="actions">
                  {!account.subscribed && (
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          window.location.assign(
                            (await api<{ url: string }>('/billing/checkout', 'POST')).url,
                          )
                        })
                      }
                    >
                      Subscribe <ArrowUpRight size={16} />
                    </button>
                  )}
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        window.location.assign(
                          (await api<{ url: string }>('/billing/portal', 'POST')).url,
                        )
                      })
                    }
                  >
                    Manage billing <ArrowUpRight size={16} />
                  </button>
                </div>
              )}
            </section>
          </>
        )}
        {tab === 'connect' && (
          <>
            <header>
              <h1>Connection guide</h1>
              <p>Use the command console to work in your sandbox.</p>
            </header>
            <section className="panel details">
              <h2>Connect from your browser</h2>
              <ol>
                <li>
                  Launch a sandbox and wait until its status is <strong>ready</strong>.
                </li>
                <li>
                  Select <strong>Connect</strong> on the sandbox row.
                </li>
                <li>
                  Enter a command such as <code>pwd</code> and choose <strong>Run</strong>.
                </li>
              </ol>
              <p>
                Commands run in separate shells with a 20-second timeout. Files persist for the life
                of your sandbox. Use <code>cd directory &amp;&amp; command</code> to switch
                directories for one command.
              </p>
              <button className="primary" onClick={() => changeTab('sandboxes')}>
                Open sandboxes <ArrowUpRight size={16} />
              </button>
            </section>
          </>
        )}
      </main>
    </div>
  )
}

function Brand() {
  return (
    <div className="brand">
      <span>
        <SquareTerminal size={21} />
      </span>
      Sandbox Cloud
    </div>
  )
}

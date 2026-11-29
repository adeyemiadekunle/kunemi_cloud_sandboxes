import { Button } from '@ui-sdk/react/button'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowUpRight,
  Box,
  Boxes,
  ChevronRight,
  CircleHelp,
  CreditCard,
  Layers3,
  LogOut,
  Plus,
} from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, type Account, type Sandbox, type SandboxConfig } from '../api'
import { SandboxWorkspace } from '../sandbox-workspace'

async function fetchAccount(): Promise<Account | null> {
  try {
    return await api<Account>('/account')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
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
    queryFn: () => api<SandboxConfig>('/config'),
  })
  const account = profile.data
  const demo = config.data?.demo
  const sandboxProfiles = config.data?.profiles ?? []
  const canStop = config.data?.can_stop ?? false
  const limits = config.data?.sandbox_limits
  const loading = profile.isPending || config.isPending
  const sandboxKey = ['sandboxes', account?.email]
  const inventory = useQuery({
    queryKey: sandboxKey,
    queryFn: () => api<Sandbox[]>('/sandboxes'),
    enabled: Boolean(account),
    refetchInterval: 4000,
  })
  const sandboxes = inventory.data ?? []
  const [launchProfile, setLaunchProfile] = useState<string | null>(null)
  const launching =
    launchProfile !== null && Boolean(account?.subscribed && limits && sandboxProfiles.length)
  const [register, setRegister] = useState(false)
  const [tab, setTab] = useState<'sandboxes' | 'kits' | 'billing' | 'connect'>('sandboxes')
  const mutation = useMutation({ mutationFn: (action: () => Promise<void>) => action() })
  const busy = mutation.isPending
  const error = (mutation.error ?? profile.error ?? config.error ?? inventory.error)?.message
  const [notice, setNotice] = useState('')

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
    setLaunchProfile(null)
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
          <h1>{register ? 'Create your account' : 'Sign in to Kunemi Cloud'}</h1>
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
            <Button type="submit" className="primary" disabled={busy}>
              {register ? 'Create account' : 'Sign in'}
            </Button>
          </form>
          <Button
            className="text-button"
            onClick={() => {
              setRegister(!register)
              mutation.reset()
            }}
          >
            {register ? 'Already have an account? Sign in' : 'New here? Create an account'}
          </Button>
        </section>
      </main>
    )

  return (
    <div className="layout">
      <aside>
        <Brand />
        <nav aria-label="Workspace">
          <Button
            className={`nav-launch${launching ? ' active' : ''}`}
            aria-current={launching ? 'page' : undefined}
            disabled={busy || !account.subscribed || !sandboxProfiles.length || !limits}
            onClick={() => {
              changeTab('sandboxes')
              setLaunchProfile(sandboxProfiles[0].id)
            }}
          >
            <Plus size={18} /> New
          </Button>
          <Button
            className={!launching && tab === 'sandboxes' ? 'active' : ''}
            aria-current={!launching && tab === 'sandboxes' ? 'page' : undefined}
            onClick={() => changeTab('sandboxes')}
          >
            <Box size={18} />
            Sandboxes
          </Button>
          <Button
            className={!launching && tab === 'kits' ? 'active' : ''}
            aria-current={!launching && tab === 'kits' ? 'page' : undefined}
            onClick={() => changeTab('kits')}
          >
            <Layers3 size={18} />
            Agent kits
          </Button>
          <Button
            className={tab === 'billing' ? 'active' : ''}
            onClick={() => changeTab('billing')}
          >
            <CreditCard size={18} />
            Billing
          </Button>
          <Button
            className={tab === 'connect' ? 'active' : ''}
            onClick={() => changeTab('connect')}
          >
            <CircleHelp size={18} />
            Connection guide
          </Button>
        </nav>
        <footer>
          <span title={account.email}>{account.email}</span>
          <Button
            aria-label="Sign out"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await api('/logout', 'POST')
                setRegister(false)
                await queryClient.cancelQueries({ queryKey: ['account'] })
                queryClient.setQueryData(['account'], null)
                queryClient.removeQueries({ queryKey: ['sandboxes'] })
                setLaunchProfile(null)
                setNotice('')
                setTab('sandboxes')
              })
            }
          >
            <LogOut size={16} />
          </Button>
        </footer>
      </aside>
      <main className="content">
        <div className="crumb">
          Workspace <ChevronRight size={14} />{' '}
          {launching
            ? 'New sandbox'
            : tab === 'connect'
              ? 'Connection guide'
              : tab === 'billing'
                ? 'Billing'
                : tab === 'kits'
                  ? 'Agent kits'
                  : 'Sandboxes'}
          {account.demo && <span className="demo">Demo mode</span>}
        </div>
        {error && (!launching || error !== mutation.error?.message) && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {(tab === 'sandboxes' || tab === 'kits') && (
          <SandboxWorkspace
            key={account.email}
            launchProfile={launchProfile}
            setLaunchProfile={setLaunchProfile}
            clearError={mutation.reset}
            view={tab}
            setView={changeTab}
            account={account}
            profiles={sandboxProfiles}
            sandboxes={sandboxes}
            canStop={canStop}
            limits={limits}
            busy={busy}
            loading={inventory.isPending}
            error={mutation.error?.message}
            perform={perform}
            openBilling={() => changeTab('billing')}
          />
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
                    <Button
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
                    </Button>
                  )}
                  <Button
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
                  </Button>
                </div>
              )}
            </section>
          </>
        )}
        {tab === 'connect' && (
          <>
            <header>
              <h1>Connection guide</h1>
              <p>Open a live browser terminal or connect from the Kunemi CLI.</p>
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
                  Type a command such as <code>pwd</code> in the terminal.
                </li>
              </ol>
              <p>
                Detach leaves the sandbox running. To connect from your computer, use
                <code> kunemi attach &lt;sandbox-id&gt;</code>.
              </p>
              <Button className="primary" onClick={() => changeTab('sandboxes')}>
                View sandboxes <ArrowUpRight size={16} />
              </Button>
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
        <Boxes size={21} aria-hidden="true" />
      </span>
      Kunemi Cloud
    </div>
  )
}

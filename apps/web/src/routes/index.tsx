import { Avatar, AvatarFallback } from '@ui-sdk/react/avatar'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@ui-sdk/react/popover'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Separator } from '@ui-sdk/react/separator'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowUpRight,
  Box,
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CreditCard,
  KeyRound,
  Layers3,
  LogOut,
  Monitor,
  Moon,
  Network,
  Plus,
  Sun,
} from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import {
  api,
  ApiError,
  type Account,
  type McpServer,
  type Sandbox,
  type SandboxConfig,
  type SecretSummary,
} from '../api'
import { SquarePaddingLeft, SquarePaddingRight } from '../kit-icons'
import { McpView } from '../mcp-view'
import { SandboxWorkspace } from '../sandbox-workspace'
import { SecretsView } from '../secrets-view'

type ThemeMode = 'system' | 'light' | 'dark'

async function fetchAccount(): Promise<Account | null> {
  try {
    return await api<Account>('/account')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

function initials(email: string) {
  const local = email.split('@')[0] ?? 'KC'
  const parts = local.split(/[._-]+/).filter(Boolean)
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  return local.slice(0, 2).toUpperCase()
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
  const registrationCodeRequired = config.data?.registration_code_required ?? !demo
  const sandboxProfiles = config.data?.profiles ?? []
  const canStop = config.data?.can_stop ?? false
  const limits = config.data?.sandbox_limits
  const computeTiers = config.data?.compute_tiers ?? []
  const loading = profile.isPending || config.isPending
  const sandboxKey = ['sandboxes', account?.email]
  const inventory = useQuery({
    queryKey: sandboxKey,
    queryFn: () => api<Sandbox[]>('/sandboxes'),
    enabled: Boolean(account),
    refetchInterval: 4000,
  })
  const sandboxes = inventory.data ?? []
  const secretQuery = useQuery({
    queryKey: ['secrets', account?.email],
    queryFn: () => api<SecretSummary[]>('/secrets'),
    enabled: Boolean(account),
  })
  const secrets = secretQuery.data ?? []
  const configuredSecrets = secrets.filter((item) => item.configured).length
  const mcpQuery = useQuery({
    queryKey: ['mcp', account?.email],
    queryFn: () => api<McpServer[]>('/mcp'),
    enabled: Boolean(account),
  })
  const mcpServers = mcpQuery.data ?? []
  const enabledMcpCount = mcpServers.filter((item) => item.enabled).length
  const [launchProfile, setLaunchProfile] = useState<string | null>(null)
  const launching =
    launchProfile !== null && Boolean(account?.subscribed && limits && sandboxProfiles.length)
  const [register, setRegister] = useState(false)
  const [tab, setTab] = useState<'sandboxes' | 'kits' | 'mcp' | 'secrets' | 'billing' | 'connect'>(
    'sandboxes',
  )
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [sidebarHidden, setSidebarHidden] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>('dark')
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

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'system') {
      const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches
      root.dataset.theme = prefersLight ? 'light' : 'dark'
    } else {
      root.dataset.theme = theme
    }
  }, [theme])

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

  const handleSignOut = () =>
    void perform(async () => {
      await api('/logout', 'POST')
      setRegister(false)
      await queryClient.cancelQueries({ queryKey: ['account'] })
      queryClient.setQueryData(['account'], null)
      queryClient.removeQueries({ queryKey: ['sandboxes'] })
      queryClient.removeQueries({ queryKey: ['secrets'] })
      queryClient.removeQueries({ queryKey: ['mcp'] })
      setLaunchProfile(null)
      setNotice('')
      setTab('sandboxes')
    })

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
          <p>On-demand cloud sandboxes powered by NVIDIA OpenShell.</p>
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
            <Field>
              <FieldLabel>Email</FieldLabel>
              <Input
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                required
              />
            </Field>
            <Field>
              <FieldLabel>Password</FieldLabel>
              <Input
                name="password"
                type="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                minLength={register ? 12 : undefined}
                placeholder={register ? 'At least 12 characters' : 'Enter your password'}
                required
              />
            </Field>
            {register && registrationCodeRequired && (
              <Field>
                <FieldLabel>Registration code</FieldLabel>
                <Input name="code" required />
              </Field>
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
    <div className={`layout${sidebarHidden ? ' sidebar-hidden' : ''}`}>
      {!sidebarHidden && (
        <aside className="sidebar">
          <div className="sidebar-top">
            <Brand />
            <Button
              className="sidebar-toggle"
              aria-label="Hide sidebar"
              onClick={() => setSidebarHidden(true)}
            >
              <SquarePaddingLeft size={16} />
            </Button>
          </div>
          <nav className="sidebar-nav" aria-label="Workspace">
            <Button
              className={`nav-item${launching ? ' active' : ''}`}
              aria-current={launching ? 'page' : undefined}
              disabled={busy || !account.subscribed || !sandboxProfiles.length || !limits}
              onClick={() => {
                changeTab('sandboxes')
                setLaunchProfile(sandboxProfiles[0].id)
              }}
            >
              <Plus size={16} /> New
            </Button>
            <Button
              className={`nav-item${!launching && tab === 'sandboxes' ? ' active' : ''}`}
              aria-current={!launching && tab === 'sandboxes' ? 'page' : undefined}
              onClick={() => changeTab('sandboxes')}
            >
              <Box size={16} />
              Sandboxes
              {sandboxes.length > 0 && <span className="nav-badge">{sandboxes.length}</span>}
            </Button>
            <Separator className="sidebar-sep" />
            <Button
              className={`nav-item${!launching && tab === 'kits' ? ' active' : ''}`}
              aria-current={!launching && tab === 'kits' ? 'page' : undefined}
              onClick={() => changeTab('kits')}
            >
              <Layers3 size={16} />
              Agent kits
            </Button>
            <Button
              className={`nav-item${tab === 'mcp' ? ' active' : ''}`}
              aria-current={tab === 'mcp' ? 'page' : undefined}
              onClick={() => changeTab('mcp')}
            >
              <Network size={16} />
              MCP
              {enabledMcpCount > 0 && <span className="nav-badge">{enabledMcpCount}</span>}
            </Button>
            <Button
              className={`nav-item${tab === 'secrets' ? ' active' : ''}`}
              aria-current={tab === 'secrets' ? 'page' : undefined}
              onClick={() => changeTab('secrets')}
            >
              <KeyRound size={16} />
              Secrets
              {configuredSecrets > 0 && <span className="nav-badge">{configuredSecrets}</span>}
            </Button>
            <Separator className="sidebar-sep" />
            <Button
              className={`nav-item${tab === 'billing' ? ' active' : ''}`}
              aria-current={tab === 'billing' ? 'page' : undefined}
              onClick={() => changeTab('billing')}
            >
              <CreditCard size={16} />
              Billing
            </Button>
            <Button
              className={`nav-item${tab === 'connect' ? ' active' : ''}`}
              aria-current={tab === 'connect' ? 'page' : undefined}
              onClick={() => changeTab('connect')}
            >
              <CircleHelp size={16} />
              Connection guide
            </Button>
          </nav>
          <footer className="sidebar-footer">
            <Popover>
              <PopoverTrigger className="account-trigger">
                <Avatar className="account-avatar">
                  <AvatarFallback>{initials(account.email)}</AvatarFallback>
                </Avatar>
                <span className="account-email" title={account.email}>
                  {account.email}
                </span>
                <ChevronDown size={14} aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent className="account-popover" side="top" sideOffset={8}>
                <div className="popover-heading" title={account.email}>
                  {account.email}
                </div>
                <PopoverClose className="popover-action" onClick={() => changeTab('billing')}>
                  <CreditCard size={15} /> Usage &amp; billing
                </PopoverClose>
                <PopoverClose className="popover-action" onClick={() => changeTab('connect')}>
                  <CircleHelp size={15} /> Connection guide
                </PopoverClose>
                <Separator className="sidebar-sep" />
                <div className="theme-row">
                  <span>Theme</span>
                  <SegmentedControl
                    className="theme-segment"
                    aria-label="Theme"
                    value={theme}
                    onValueChange={(value) => {
                      if (value === 'system' || value === 'light' || value === 'dark')
                        setTheme(value)
                    }}
                  >
                    <SegmentedControlIndicator />
                    <SegmentedControlItem value="system" aria-label="System theme">
                      <Monitor size={14} />
                    </SegmentedControlItem>
                    <SegmentedControlItem value="light" aria-label="Light theme">
                      <Sun size={14} />
                    </SegmentedControlItem>
                    <SegmentedControlItem value="dark" aria-label="Dark theme">
                      <Moon size={14} />
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>
              </PopoverContent>
            </Popover>
            <Button
              className="signout-btn"
              aria-label="Sign out"
              disabled={busy}
              onClick={handleSignOut}
            >
              <LogOut size={15} />
            </Button>
          </footer>
        </aside>
      )}
      <div className="workspace-column">
        {account.demo && !bannerDismissed && (
          <div className="top-banner" role="status">
            <span>
              Demo workspace active — simulated cloud sandboxes are ready with no payment required.
            </span>
            <Button className="top-banner-dismiss" onClick={() => setBannerDismissed(true)}>
              Dismiss
            </Button>
          </div>
        )}
        <main className="content">
          <div className="crumb">
            {sidebarHidden && (
              <Button
                className="sidebar-toggle"
                aria-label="Show sidebar"
                onClick={() => setSidebarHidden(false)}
              >
                <SquarePaddingRight size={16} />
              </Button>
            )}
            Workspace <ChevronRight size={14} />{' '}
            {launching
              ? 'New sandbox'
              : tab === 'connect'
                ? 'Connection guide'
                : tab === 'billing'
                  ? 'Billing'
                  : tab === 'secrets'
                    ? 'Secrets'
                    : tab === 'mcp'
                      ? 'MCP servers'
                      : tab === 'kits'
                        ? 'Agent kits'
                        : 'Sandboxes'}
            {account.demo && <span className="demo-pill">Demo mode</span>}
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
              secrets={secrets}
              enabledMcpCount={enabledMcpCount}
              openMcp={() => changeTab('mcp')}
              canStop={canStop}
              limits={limits}
              computeTiers={computeTiers}
              busy={busy}
              loading={inventory.isPending}
              error={mutation.error?.message}
              perform={perform}
              openBilling={() => changeTab('billing')}
            />
          )}
          {tab === 'mcp' && (
            <McpView
              accountEmail={account.email}
              servers={mcpServers}
              busy={busy}
              perform={perform}
            />
          )}
          {tab === 'secrets' && (
            <SecretsView
              accountEmail={account.email}
              secrets={secrets}
              busy={busy}
              perform={perform}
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
    </div>
  )
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">
        <Boxes size={17} aria-hidden="true" />
      </span>
      Kunemi Cloud
    </div>
  )
}

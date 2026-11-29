import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import { Button } from '@ui-sdk/react/button'
import { useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Box,
  Braces,
  Code2,
  Copy,
  Layers3,
  Orbit,
  Plus,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import {
  api,
  type Account,
  type Output,
  type Sandbox,
  type SandboxLimits,
  type SandboxProfile,
} from './api'

const SandboxLauncher = lazy(() => import('./sandbox-launcher'))
const BrowserTerminal = lazy(() => import('./browser-terminal'))

const kits = {
  shell: { icon: SquareTerminal, description: 'A Linux shell for bringing your own tools.' },
  codex: { icon: Code2, description: 'Run OpenAI Codex in an isolated workspace.' },
  claude: { icon: Sparkles, description: 'Run Anthropic Claude Code in an isolated workspace.' },
  opencode: { icon: Braces, description: 'Run OpenCode with the model provider you configure.' },
  antigravity: { icon: Orbit, description: 'Run Google Antigravity CLI (agy).' },
}

function kitInfo(id: string) {
  return kits[id as keyof typeof kits] ?? kits.shell
}

function active(sandbox: Sandbox) {
  return !['stopped', 'missing'].includes(sandbox.state)
}

function statusLabel(state: string) {
  if (state === 'ready') return 'Running'
  if (state === 'unknown') return 'Unconfirmed'
  return state.charAt(0).toUpperCase() + state.slice(1)
}

function deadline(sandbox: Sandbox) {
  if (sandbox.state === 'stopped') return 'Workspace saved'
  if (sandbox.expires <= 0) return '—'
  const time = new Date(sandbox.expires * 1000).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `${sandbox.on_timeout === 'stop' ? 'Stops' : 'Deletes'} at ${time}`
}

type WorkspaceProps = {
  launchProfile: string | null
  setLaunchProfile: (profile: string | null) => void
  clearError: () => void
  account: Account
  profiles: SandboxProfile[]
  sandboxes: Sandbox[]
  canStop: boolean
  limits?: SandboxLimits
  busy: boolean
  loading: boolean
  error?: string
  perform: (action: () => Promise<void>) => void
  openBilling: () => void
  view: 'sandboxes' | 'kits'
  setView: (view: 'sandboxes' | 'kits') => void
}

export function SandboxWorkspace({
  launchProfile,
  setLaunchProfile,
  clearError,
  account,
  profiles,
  sandboxes,
  canStop,
  limits,
  busy,
  loading,
  error,
  perform,
  openBilling,
  view,
  setView,
}: WorkspaceProps) {
  const queryClient = useQueryClient()
  const queryKey = ['sandboxes', account.email]
  const [selectedId, setSelectedId] = useState('')
  const [mode, setMode] = useState<'overview' | 'terminal' | 'command'>('overview')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [kitSearch, setKitSearch] = useState('')
  const [copiedKit, setCopiedKit] = useState('')
  const selected = sandboxes.find((sandbox) => sandbox.id === selectedId)
  const canConnect = selected?.state === 'ready' && account.subscribed
  const shownMode = canConnect ? mode : 'overview'
  const visible = sandboxes.filter((sandbox) => {
    const text = `${sandbox.label} ${sandbox.profile} ${sandbox.id}`.toLowerCase()
    return (
      text.includes(search.trim().toLowerCase()) &&
      (filter === 'all' ||
        (filter === 'active' && active(sandbox)) ||
        (filter === 'stopped' && sandbox.state === 'stopped'))
    )
  })
  const visibleKits = profiles.filter(({ id, label }) =>
    `${id} ${label} ${kitInfo(id).description}`
      .toLowerCase()
      .includes(kitSearch.trim().toLowerCase()),
  )

  function openSandbox(id: string, nextMode: typeof mode) {
    setSelectedId(id)
    setMode(nextMode)
  }

  function openLauncher(id: string) {
    clearError()
    setLaunchProfile(id)
  }

  function goTo(nextView: WorkspaceProps['view']) {
    openSandbox('', 'overview')
    setView(nextView)
  }

  function changeRuntime(sandbox: Sandbox, action: 'start' | 'stop') {
    if (action === 'stop' && !window.confirm(`Stop ${sandbox.label}? Running processes will end.`))
      return
    perform(async () => {
      await api(`/sandboxes/${sandbox.id}/${action}`, 'POST')
      setMode('overview')
      await queryClient.invalidateQueries({ queryKey })
    })
  }

  function remove(sandbox: Sandbox) {
    if (!window.confirm(`Delete ${sandbox.label} and its files?`)) return
    perform(async () => {
      await api(`/sandboxes/${sandbox.id}`, 'DELETE')
      await queryClient.invalidateQueries({ queryKey })
      if (selectedId === sandbox.id) openSandbox('', 'overview')
    })
  }

  const profileLabel = (id: string) => profiles.find((profile) => profile.id === id)?.label ?? id
  const canLaunch = account.subscribed && !busy && Boolean(limits)

  if (launchProfile !== null && limits && account.subscribed && profiles.length > 0) {
    return (
      <Suspense fallback={<p role="status">Loading launcher…</p>}>
        <SandboxLauncher
          key={launchProfile}
          kitIcon={(id) => kitInfo(id).icon}
          initialProfile={launchProfile}
          profiles={profiles}
          canStop={canStop}
          limits={limits}
          busy={busy}
          error={error}
          cancel={() => {
            clearError()
            setLaunchProfile(null)
          }}
          launch={(event) => {
            event.preventDefault()
            const fields = new FormData(event.currentTarget)
            perform(async () => {
              const sandbox = await api<Sandbox>('/sandboxes', 'POST', {
                label: fields.get('label'),
                profile: fields.get('profile'),
                ttl_hours: Number(
                  fields.get('duration') === 'custom'
                    ? fields.get('ttl_hours')
                    : fields.get('duration'),
                ),
                on_timeout: fields.get('on_timeout') ?? undefined,
              })
              await queryClient.cancelQueries({ queryKey })
              queryClient.setQueryData<Sandbox[]>(queryKey, (current) => [
                sandbox,
                ...(current ?? []).filter(({ id }) => id !== sandbox.id),
              ])
              void queryClient.invalidateQueries({ queryKey })
              setLaunchProfile(null)
              setView('sandboxes')
              openSandbox(sandbox.id, 'overview')
            })
          }}
        />
      </Suspense>
    )
  }

  return (
    <>
      {!account.subscribed && (
        <div className="notice subscription-notice">
          <span>Activate a subscription to launch or connect to a sandbox.</span>
          <Button className="text-button" onClick={openBilling}>
            Open billing
          </Button>
        </div>
      )}

      {view === 'kits' ? (
        <>
          <header className="page-heading">
            <div>
              <h1>Agent kits</h1>
              <p>Choose an agent or a shell to start a new sandbox.</p>
            </div>
          </header>
          <div className="kit-toolbar">
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <input
                aria-label="Search agent kits"
                placeholder="Search agent kits"
                value={kitSearch}
                onChange={(event) => setKitSearch(event.target.value)}
              />
            </label>
            <span>{visibleKits.length} available</span>
          </div>
          <div className="kit-grid">
            {visibleKits.map(({ id, label }) => {
              const { icon: Icon, description } = kitInfo(id)
              const command = `kunemi launch my-workspace --profile ${id} --attach`
              return (
                <article key={id} className="panel kit-card">
                  <span className={`kit-icon ${id}`}>
                    <Icon size={22} />
                  </span>
                  <div>
                    <h2>{label}</h2>
                    <p>{description}</p>
                  </div>
                  <Button
                    className="secondary"
                    disabled={!canLaunch}
                    onClick={() => openLauncher(id)}
                  >
                    Configure <ArrowRight size={15} />
                  </Button>
                  <div className="kit-command">
                    <code>{command}</code>
                    <Button
                      className="icon-button"
                      aria-label={`Copy ${label} launch command`}
                      onClick={() => {
                        setCopiedKit('')
                        perform(async () => {
                          await navigator.clipboard.writeText(command)
                          setCopiedKit(id)
                        })
                      }}
                    >
                      {copiedKit === id ? 'Copied' : <Copy size={15} />}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
          {visibleKits.length === 0 && (
            <p className="empty">
              {kitSearch ? 'No kits match your search.' : 'No kits are available on this gateway.'}
            </p>
          )}
        </>
      ) : selected ? (
        <>
          <Button className="back-link" onClick={() => openSandbox('', 'overview')}>
            <ArrowLeft size={16} /> All sandboxes
          </Button>
          <header className="page-heading">
            <div>
              <h1>{selected.label}</h1>
              <p>
                {profileLabel(selected.profile)} · {deadline(selected)}
              </p>
            </div>
            <span className={`status ${selected.state}`}>{statusLabel(selected.state)}</span>
          </header>
          <section className="panel workspace-panel" aria-label="Sandbox workspace">
            <Tabs
              value={shownMode}
              onValueChange={(value) => {
                if (value === 'overview' || value === 'terminal' || value === 'command')
                  setMode(value)
              }}
            >
              <div className="workspace-toolbar">
                <TabsList className="workspace-tabs" aria-label="Sandbox tools">
                  <TabsTab value="overview">Overview</TabsTab>
                  <TabsTab value="terminal" disabled={!canConnect}>
                    Terminal
                  </TabsTab>
                  <TabsTab value="command" disabled={!canConnect}>
                    Run command
                  </TabsTab>
                </TabsList>
                <div className="sandbox-controls">
                  {canStop && selected.state === 'stopped' && (
                    <Button
                      className="secondary"
                      disabled={busy || !account.subscribed}
                      onClick={() => changeRuntime(selected, 'start')}
                    >
                      Start
                    </Button>
                  )}
                  {canStop && selected.state === 'ready' && (
                    <Button
                      className="secondary"
                      disabled={busy}
                      onClick={() => changeRuntime(selected, 'stop')}
                    >
                      Stop
                    </Button>
                  )}
                  <Button
                    className="icon-button"
                    aria-label={`Delete ${selected.label}`}
                    disabled={busy || selected.state === 'deleting'}
                    onClick={() => remove(selected)}
                  >
                    <Trash2 size={16} />
                  </Button>
                </div>
              </div>
              <TabsPanel value="overview" className="workspace-meta">
                {selected.state === 'stopped' && (
                  <p>Start this sandbox to open a fresh shell in its saved workspace.</p>
                )}
                {selected.state === 'ready' && (
                  <p>Connect from your terminal with the Kunemi CLI.</p>
                )}
                {selected.state !== 'ready' && selected.state !== 'stopped' && (
                  <p>Current state: {statusLabel(selected.state)}.</p>
                )}
                <code>kunemi attach {selected.id}</code>
              </TabsPanel>
              <TabsPanel value="terminal">
                {shownMode === 'terminal' && (
                  <Suspense fallback={<p className="workspace-meta">Loading terminal…</p>}>
                    <BrowserTerminal
                      key={selected.id}
                      id={selected.id}
                      onDetach={() => setMode('overview')}
                    />
                  </Suspense>
                )}
              </TabsPanel>
              <TabsPanel value="command">
                {shownMode === 'command' && (
                  <CommandConsole
                    key={selected.id}
                    id={selected.id}
                    busy={busy}
                    perform={perform}
                  />
                )}
              </TabsPanel>
            </Tabs>
          </section>
        </>
      ) : (
        <>
          <header className="page-heading">
            <div>
              <h1>Sandboxes</h1>
              <p>Launch and manage isolated workspaces for your coding agents.</p>
            </div>
            <Button
              className="primary"
              disabled={!canLaunch || profiles.length === 0}
              onClick={() => openLauncher(profiles[0].id)}
            >
              <Plus size={17} /> New sandbox
            </Button>
          </header>
          <div className="capacity-grid" aria-label="Sandbox capacity">
            <div className="panel capacity">
              <Activity size={19} />
              <div>
                <span>Active compute</span>
                <strong>
                  {sandboxes.filter(active).length}
                  {limits && <small> / {limits.active_per_account}</small>}
                </strong>
              </div>
            </div>
            <div className="panel capacity">
              <Layers3 size={19} />
              <div>
                <span>Stored sandboxes</span>
                <strong>
                  {sandboxes.length}
                  {limits && <small> / {limits.stored_per_account}</small>}
                </strong>
              </div>
            </div>
          </div>
          <section className="panel inventory" aria-label="Sandbox inventory">
            {sandboxes.length > 0 && (
              <div className="inventory-toolbar">
                <label className="search-field">
                  <Search size={16} aria-hidden="true" />
                  <input
                    aria-label="Search sandboxes"
                    placeholder="Search sandboxes"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <select
                  aria-label="Sandbox status"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                >
                  <option value="all">All statuses</option>
                  <option value="active">Active</option>
                  <option value="stopped">Stopped</option>
                </select>
              </div>
            )}
            {loading ? (
              <div className="empty">
                <p>Loading sandboxes…</p>
              </div>
            ) : sandboxes.length === 0 ? (
              <div className="empty inventory-empty">
                <span className="empty-mark">
                  <Box size={28} />
                </span>
                <h2>No sandboxes yet</h2>
                <p>Launch from an agent kit or start with a shell.</p>
                <div className="actions">
                  <Button
                    className="primary"
                    disabled={!canLaunch || profiles.length === 0}
                    onClick={() => openLauncher(profiles[0].id)}
                  >
                    <Plus size={16} /> New sandbox
                  </Button>
                  <Button className="secondary" onClick={() => goTo('kits')}>
                    Browse agent kits <ArrowRight size={15} />
                  </Button>
                </div>
              </div>
            ) : visible.length === 0 ? (
              <div className="empty">
                <p>No sandboxes match your filters.</p>
              </div>
            ) : (
              <>
                <div className="inventory-labels" aria-hidden="true">
                  <span>Sandbox</span>
                  <span>Status</span>
                  <span>Runtime</span>
                  <span />
                </div>
                {visible.map((sandbox) => {
                  const Icon = kitInfo(sandbox.profile).icon
                  return (
                    <div className="inventory-row" key={sandbox.id}>
                      <Button
                        className="sandbox-name"
                        onClick={() => openSandbox(sandbox.id, 'overview')}
                      >
                        <span className={`kit-icon ${sandbox.profile}`}>
                          <Icon size={18} />
                        </span>
                        <span>
                          <strong>{sandbox.label}</strong>
                          <small>{profileLabel(sandbox.profile)}</small>
                        </span>
                      </Button>
                      <span className={`status ${sandbox.state}`}>
                        {statusLabel(sandbox.state)}
                      </span>
                      <span className="inventory-deadline">{deadline(sandbox)}</span>
                      <div className="sandbox-controls">
                        {canStop && sandbox.state === 'stopped' ? (
                          <Button
                            className="secondary"
                            disabled={busy || !account.subscribed}
                            onClick={() => changeRuntime(sandbox, 'start')}
                          >
                            Start
                          </Button>
                        ) : (
                          <Button
                            className="secondary"
                            disabled={busy || sandbox.state !== 'ready' || !account.subscribed}
                            onClick={() => openSandbox(sandbox.id, 'terminal')}
                          >
                            Connect <ArrowUpRight size={15} />
                          </Button>
                        )}
                        <Button
                          className="icon-button"
                          aria-label={`Delete ${sandbox.label}`}
                          disabled={busy || sandbox.state === 'deleting'}
                          onClick={() => remove(sandbox)}
                        >
                          <Trash2 size={16} />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </>
            )}
          </section>
        </>
      )}
    </>
  )
}

function CommandConsole({
  id,
  busy,
  perform,
}: {
  id: string
  busy: boolean
  perform: WorkspaceProps['perform']
}) {
  const [history, setHistory] = useState<string[]>([])
  return (
    <section className="console" aria-label="Command console">
      <pre aria-live="polite">{history.join('\n\n') || 'Run a command in a separate shell.'}</pre>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const form = event.currentTarget
          const command = new FormData(form).get('command')
          perform(async () => {
            const output = await api<Output>(`/sandboxes/${id}/exec`, 'POST', { command })
            setHistory((previous) => [
              ...previous.slice(-19),
              [
                `$ ${command}`,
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
        <Button type="submit" className="primary" disabled={busy}>
          Run
        </Button>
      </form>
    </section>
  )
}

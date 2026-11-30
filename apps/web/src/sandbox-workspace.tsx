import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Meter, MeterIndicator, MeterTrack } from '@ui-sdk/react/meter'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import { useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  Copy,
  Layers3,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import {
  api,
  type Account,
  type ComputeTier,
  type Output,
  type Sandbox,
  type SandboxLimits,
  type SandboxProfile,
  type SecretSummary,
} from './api'
import { KitIcon } from './kit-icons'

const SandboxLauncher = lazy(() => import('./sandbox-launcher'))
const BrowserTerminal = lazy(() => import('./browser-terminal'))

const kits = {
  shell: { description: 'A Linux shell for bringing your own tools.' },
  codex: { description: 'Run OpenAI Codex in an isolated workspace.' },
  claude: { description: 'Run Anthropic Claude Code in an isolated workspace.' },
  opencode: { description: 'Run OpenCode with the model provider you configure.' },
  antigravity: { description: 'Run Google Antigravity CLI (agy).' },
}

const statusOptions = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'stopped', label: 'Sleeping' },
]

function kitInfo(id: string) {
  return kits[id as keyof typeof kits] ?? kits.shell
}

function active(sandbox: Sandbox) {
  return !['stopped', 'missing'].includes(sandbox.state)
}

function statusLabel(state: string) {
  if (state === 'ready') return 'Running'
  if (state === 'stopped') return 'Sleeping'
  if (state === 'unknown') return 'Unconfirmed'
  return state.charAt(0).toUpperCase() + state.slice(1)
}

function deadline(sandbox: Sandbox) {
  if (sandbox.state === 'stopped') return 'Sleeping · files saved'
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
  secrets: SecretSummary[]
  enabledMcpCount: number
  openMcp: () => void
  canStop: boolean
  limits?: SandboxLimits
  computeTiers: ComputeTier[]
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
  secrets,
  enabledMcpCount,
  openMcp,
  canStop,
  limits,
  computeTiers,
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
  const [pendingTerminalId, setPendingTerminalId] = useState('')
  const [mode, setMode] = useState<'overview' | 'terminal' | 'command'>('overview')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [kitSearch, setKitSearch] = useState('')
  const [copiedKit, setCopiedKit] = useState('')
  const selected = sandboxes.find((sandbox) => sandbox.id === selectedId)
  const canConnect = selected?.state === 'ready' && account.subscribed
  const shownMode = canConnect ? mode : 'overview'

  useEffect(() => {
    if (pendingTerminalId && selected?.id === pendingTerminalId && selected.state === 'ready') {
      setMode('terminal')
      setPendingTerminalId('')
    }
  }, [pendingTerminalId, selected?.id, selected?.state])
  const activeCount = sandboxes.filter(active).length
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
    if (!id) setPendingTerminalId('')
  }

  function wakeAndConnect(sandbox: Sandbox) {
    openSandbox(sandbox.id, 'overview')
    setPendingTerminalId(sandbox.id)
    perform(async () => {
      await api(`/sandboxes/${sandbox.id}/start`, 'POST')
      await queryClient.invalidateQueries({ queryKey })
    })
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
          accountEmail={account.email}
          secrets={secrets}
          enabledMcpCount={enabledMcpCount}
          openMcp={openMcp}
          initialProfile={launchProfile}
          profiles={profiles}
          canStop={canStop}
          limits={limits}
          computeTiers={computeTiers}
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
                repo_url: fields.get('repo_url') || undefined,
                compute: fields.get('compute') || undefined,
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

  const starterPrompt = 'kunemi launch my-workspace --profile claude --attach'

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
              <p>Curated coding-agent kits ready to launch in a Kunemi Cloud Sandbox.</p>
            </div>
          </header>
          <div className="kit-prompt-bar">
            <code>{starterPrompt}</code>
            <Button
              className="icon-button"
              aria-label="Copy quickstart CLI command"
              onClick={() => {
                setCopiedKit('')
                perform(async () => {
                  await navigator.clipboard.writeText(starterPrompt)
                  setCopiedKit('__prompt__')
                })
              }}
            >
              {copiedKit === '__prompt__' ? 'Copied' : <Copy size={14} />}
            </Button>
          </div>
          <div className="kit-toolbar">
            <label className="search-field">
              <Search size={15} aria-hidden="true" />
              <Input
                aria-label="Search agent kits"
                placeholder="Search kits…"
                value={kitSearch}
                onChange={(event) => setKitSearch(event.target.value)}
              />
            </label>
            <span className="kit-count">{visibleKits.length} available</span>
          </div>
          <div className="kit-grid">
            {visibleKits.map(({ id, label }) => {
              const { description } = kitInfo(id)
              const command = `kunemi launch my-workspace --profile ${id} --attach`
              return (
                <article key={id} className="panel kit-card">
                  <div className="kit-card-top">
                    <div className="kit-card-identity">
                      <span className={`kit-icon ${id}`}>
                        <KitIcon id={id} size={20} />
                      </span>
                      <div className="kit-card-title">
                        <h2>{label}</h2>
                        <span className="kit-version">v2</span>
                      </div>
                    </div>
                    <Button
                      className="secondary"
                      disabled={!canLaunch}
                      onClick={() => openLauncher(id)}
                    >
                      Configure <ArrowRight size={14} />
                    </Button>
                  </div>
                  <p>{description}</p>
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
                      {copiedKit === id ? 'Copied' : <Copy size={14} />}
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
                    <Trash2 size={15} />
                  </Button>
                </div>
              </div>
              <TabsPanel value="overview" className="workspace-meta">
                {pendingTerminalId === selected.id && selected.state !== 'ready' ? (
                  <p role="status">
                    Waking sandbox… files and agent history are preserved. Terminal will open
                    automatically.
                  </p>
                ) : selected.state === 'stopped' ? (
                  <>
                    <p>
                      This sandbox is sleeping with your <code>/sandbox</code> files and agent
                      history saved. Wake it to reconnect right where you left off.
                    </p>
                    {canStop && (
                      <div className="actions mt-3">
                        <Button
                          className="primary"
                          disabled={busy || !account.subscribed}
                          onClick={() => wakeAndConnect(selected)}
                        >
                          Wake &amp; Connect <ArrowUpRight size={14} />
                        </Button>
                      </div>
                    )}
                  </>
                ) : selected.state === 'ready' ? (
                  <p>
                    Connect from the Terminal tab or your local CLI.
                    {selected.idle_timeout_seconds && selected.idle_timeout_seconds > 0
                      ? ` Auto-sleeps after ${Math.round(selected.idle_timeout_seconds / 60)} min idle while keeping files saved.`
                      : ''}
                  </p>
                ) : (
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
              <p>Where your work runs — the cloud computers your agents and tools spin up.</p>
            </div>
            <Button
              className="secondary"
              disabled={!canLaunch || profiles.length === 0}
              onClick={() => openLauncher(profiles[0].id)}
            >
              <Plus size={16} /> New sandbox
            </Button>
          </header>
          <div className="capacity-grid" aria-label="Sandbox capacity">
            <div className="panel capacity">
              <div className="capacity-header">
                <span className="capacity-title">
                  <Activity size={16} /> Active compute
                </span>
                <strong className="capacity-count">
                  {activeCount}
                  {limits && <small> / {limits.active_per_account}</small>}
                </strong>
              </div>
              <Meter
                className="capacity-meter"
                aria-label="Active compute quota"
                value={activeCount}
                min={0}
                max={limits?.active_per_account || 1}
              >
                <MeterTrack>
                  <MeterIndicator />
                </MeterTrack>
              </Meter>
            </div>
            <div className="panel capacity">
              <div className="capacity-header">
                <span className="capacity-title">
                  <Layers3 size={16} /> Stored sandboxes
                </span>
                <strong className="capacity-count">
                  {sandboxes.length}
                  {limits && <small> / {limits.stored_per_account}</small>}
                </strong>
              </div>
              <Meter
                className="capacity-meter"
                aria-label="Stored sandboxes quota"
                value={sandboxes.length}
                min={0}
                max={limits?.stored_per_account || 1}
              >
                <MeterTrack>
                  <MeterIndicator />
                </MeterTrack>
              </Meter>
            </div>
          </div>
          <section
            className={`panel inventory${!loading && sandboxes.length === 0 ? ' inventory-empty-shell' : ''}`}
            aria-label="Sandbox inventory"
          >
            {sandboxes.length > 0 && (
              <div className="inventory-toolbar">
                <label className="search-field">
                  <Search size={15} aria-hidden="true" />
                  <Input
                    aria-label="Search sandboxes"
                    placeholder="Search sandboxes…"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <Select
                  items={statusOptions}
                  value={filter}
                  onValueChange={(value) => value && setFilter(value)}
                >
                  <SelectTrigger className="status-select-trigger" aria-label="Sandbox status">
                    <SelectValue />
                    <ChevronDown size={14} aria-hidden="true" />
                  </SelectTrigger>
                  <SelectContent className="status-select-content">
                    {statusOptions.map((option) => (
                      <SelectItem
                        className="status-select-item"
                        key={option.value}
                        value={option.value}
                      >
                        {option.label}
                        <SelectItemIndicator>
                          <Check size={14} />
                        </SelectItemIndicator>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {loading ? (
              <div className="empty">
                <p>Loading sandboxes…</p>
              </div>
            ) : sandboxes.length === 0 ? (
              <div className="empty inventory-empty">
                <span className="empty-mark">
                  <Box size={24} />
                </span>
                <h2>No sandboxes yet</h2>
                <p>Launch from an agent kit or start with a shell.</p>
                <div className="actions">
                  <Button
                    className="primary"
                    disabled={!canLaunch || profiles.length === 0}
                    onClick={() => openLauncher(profiles[0].id)}
                  >
                    <Plus size={15} /> New sandbox
                  </Button>
                  <Button className="secondary" onClick={() => goTo('kits')}>
                    Browse agent kits <ArrowRight size={14} />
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
                {visible.map((sandbox) => (
                  <div className="inventory-row" key={sandbox.id}>
                    <Button
                      className="sandbox-name"
                      onClick={() => openSandbox(sandbox.id, 'overview')}
                    >
                      <span className={`kit-icon ${sandbox.profile}`}>
                        <KitIcon id={sandbox.profile} size={17} />
                      </span>
                      <span>
                        <strong>{sandbox.label}</strong>
                        <small>{profileLabel(sandbox.profile)}</small>
                      </span>
                    </Button>
                    <span className={`status ${sandbox.state}`}>{statusLabel(sandbox.state)}</span>
                    <span className="inventory-deadline">{deadline(sandbox)}</span>
                    <div className="sandbox-controls">
                      {canStop && sandbox.state === 'stopped' ? (
                        <Button
                          className="secondary"
                          disabled={busy || !account.subscribed}
                          onClick={() => wakeAndConnect(sandbox)}
                        >
                          Wake &amp; Connect <ArrowUpRight size={14} />
                        </Button>
                      ) : (
                        <Button
                          className="secondary"
                          disabled={busy || sandbox.state !== 'ready' || !account.subscribed}
                          onClick={() => openSandbox(sandbox.id, 'terminal')}
                        >
                          Connect <ArrowUpRight size={14} />
                        </Button>
                      )}
                      <Button
                        className="icon-button"
                        aria-label={`Delete ${sandbox.label}`}
                        disabled={busy || sandbox.state === 'deleting'}
                        onClick={() => remove(sandbox)}
                      >
                        <Trash2 size={15} />
                      </Button>
                    </div>
                  </div>
                ))}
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
        <Input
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

import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Plus, Server, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, type McpServer } from './api'

const MCP_PRESETS = [
  { name: 'cloudflare', label: 'Cloudflare', url: 'https://docs.mcp.cloudflare.com/mcp' },
  { name: 'linear', label: 'Linear', url: 'https://mcp.linear.app/mcp' },
  { name: 'notion', label: 'Notion', url: 'https://mcp.notion.com/mcp' },
  { name: 'github', label: 'GitHub', url: 'https://api.githubcopilot.com/mcp/' },
  { name: 'jira', label: 'Jira', url: 'https://mcp.atlassian.com/v1/sse' },
  { name: 'grafana', label: 'Grafana', url: 'https://mcp.grafana.com/mcp' },
]

export function McpView({
  accountEmail,
  servers,
  busy,
  perform,
}: {
  accountEmail: string
  servers: McpServer[]
  busy: boolean
  perform: (action: () => Promise<void>) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const queryKey = ['mcp', accountEmail]
  const existingNames = new Set(servers.map((item) => item.name))

  function addServer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim() || !url.trim()) return
    perform(async () => {
      await api<McpServer>('/mcp', 'POST', { name: name.trim(), url: url.trim() })
      await queryClient.invalidateQueries({ queryKey })
      setName('')
      setUrl('')
    })
  }

  function quickAdd(preset: (typeof MCP_PRESETS)[number]) {
    perform(async () => {
      await api<McpServer>('/mcp', 'POST', { name: preset.name, url: preset.url })
      await queryClient.invalidateQueries({ queryKey })
    })
  }

  function toggleServer(server: McpServer, enabled: boolean) {
    perform(async () => {
      await api<McpServer>(`/mcp/${encodeURIComponent(server.id)}`, 'PATCH', { enabled })
      await queryClient.invalidateQueries({ queryKey })
    })
  }

  function deleteServer(server: McpServer) {
    perform(async () => {
      await api(`/mcp/${encodeURIComponent(server.id)}`, 'DELETE')
      await queryClient.invalidateQueries({ queryKey })
    })
  }

  return (
    <>
      <header className="page-heading">
        <div>
          <h1>MCP servers</h1>
          <p>
            Connect Model Context Protocol servers to give your agents tools. Enabled servers are
            automatically written to <code>/sandbox/.mcp.json</code> when a sandbox starts.
          </p>
        </div>
      </header>
      <section className="panel mcp-section">
        <h2>Quick connect</h2>
        <div className="mcp-presets">
          {MCP_PRESETS.map((preset) => {
            const added = existingNames.has(preset.name)
            return (
              <div key={preset.name} className="mcp-preset-row">
                <div className="mcp-preset-identity">
                  <span className="kit-icon shell">
                    <Server size={15} />
                  </span>
                  <div>
                    <strong>{preset.label}</strong>
                    <code>{preset.url}</code>
                  </div>
                </div>
                <Button
                  className="secondary"
                  disabled={busy || added}
                  onClick={() => quickAdd(preset)}
                >
                  {added ? 'Added' : 'Connect'} {!added && <ArrowUpRight size={14} />}
                </Button>
              </div>
            )
          })}
        </div>
      </section>
      <section className="panel mcp-section">
        <h2>Add a custom server</h2>
        <form className="mcp-custom-form" onSubmit={addServer}>
          <Field>
            <FieldLabel>Server name</FieldLabel>
            <Input
              name="mcp_name"
              placeholder="e.g. internal-docs"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={48}
              required
            />
          </Field>
          <Field>
            <FieldLabel>Server URL</FieldLabel>
            <Input
              name="mcp_url"
              type="url"
              placeholder="https://mcp.example.com/mcp"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              maxLength={512}
              required
            />
          </Field>
          <Button type="submit" className="primary" disabled={busy || !name.trim() || !url.trim()}>
            <Plus size={15} /> Add server
          </Button>
        </form>
      </section>
      <section className="panel mcp-section">
        <h2>Configured servers ({servers.length})</h2>
        {servers.length === 0 ? (
          <p>No MCP servers configured yet. Connect a preset above or add a custom endpoint.</p>
        ) : (
          <div className="mcp-list">
            {servers.map((server) => (
              <div key={server.id} className="mcp-row">
                <div className="mcp-row-info">
                  <strong>{server.name}</strong>
                  <code>{server.url}</code>
                </div>
                <div className="mcp-row-controls">
                  <label className="mcp-switch-label">
                    <span>{server.enabled ? 'Enabled' : 'Disabled'}</span>
                    <Switch
                      checked={server.enabled}
                      disabled={busy}
                      onCheckedChange={(checked) => toggleServer(server, checked)}
                    >
                      <SwitchThumb />
                    </Switch>
                  </label>
                  <Button
                    className="icon-button"
                    aria-label={`Delete ${server.name}`}
                    disabled={busy}
                    onClick={() => deleteServer(server)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}

import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import { useQueryClient } from '@tanstack/react-query'
import { Check, GitBranch, KeyRound, ShieldCheck, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api, type SecretSummary } from './api'
import { KitIcon } from './kit-icons'

export type SecretMeta = {
  name: string
  label: string
  promptLabel: string
  placeholder: string
  description: string
  profile?: string
}

export const SECRET_CATALOG: SecretMeta[] = [
  {
    name: 'ANTHROPIC_API_KEY',
    label: 'Anthropic API key',
    promptLabel: 'your Anthropic API key',
    placeholder: 'sk-ant-api03-…',
    description: 'Authenticates Claude Code inside your cloud sandboxes.',
    profile: 'claude',
  },
  {
    name: 'OPENAI_API_KEY',
    label: 'OpenAI API key',
    promptLabel: 'your OpenAI API key',
    placeholder: 'sk-proj-…',
    description: 'Authenticates OpenAI Codex inside your cloud sandboxes.',
    profile: 'codex',
  },
  {
    name: 'GEMINI_API_KEY',
    label: 'Gemini API key',
    promptLabel: 'your Gemini API key',
    placeholder: 'AIza…',
    description: 'Authenticates Google Antigravity CLI inside your cloud sandboxes.',
    profile: 'antigravity',
  },
  {
    name: 'OPENCODE_API_KEY',
    label: 'OpenCode provider key',
    promptLabel: 'your provider API key',
    placeholder: 'sk-…',
    description: 'Authenticates your configured model provider for OpenCode.',
    profile: 'opencode',
  },
  {
    name: 'GITHUB_TOKEN',
    label: 'GitHub token',
    promptLabel: 'GitHub token',
    placeholder: 'ghp_… or github_pat_…',
    description: 'Enables cloning private repositories and opening pull requests.',
  },
  {
    name: 'GIT_SIGNING_KEY',
    label: 'Signing key',
    promptLabel: 'signing key',
    placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----',
    description: 'Signs Git commits created inside your sandboxes.',
  },
]

export function secretForProfile(profileId: string): SecretMeta | undefined {
  return SECRET_CATALOG.find((item) => item.profile === profileId)
}

export function secretMeta(name: string): SecretMeta {
  return (
    SECRET_CATALOG.find((item) => item.name === name) ?? {
      name,
      label: name,
      promptLabel: name,
      placeholder: 'Enter secret value',
      description: 'Stored securely for your workspace.',
    }
  )
}

export function SecretTokenPopover({
  name,
  secret,
  accountEmail,
  icon,
  tone = 'amber',
}: {
  name: string
  secret?: SecretSummary
  accountEmail: string
  icon?: ReactNode
  tone?: 'amber' | 'neutral'
}) {
  const queryClient = useQueryClient()
  const meta = secretMeta(name)
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const configured = Boolean(secret?.configured)

  async function saveSecret() {
    if (!value.trim()) return
    setSaving(true)
    setError('')
    try {
      await api<SecretSummary>(`/secrets/${encodeURIComponent(name)}`, 'PUT', {
        value: value.trim(),
      })
      await queryClient.invalidateQueries({ queryKey: ['secrets', accountEmail] })
      setValue('')
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save secret')
    } finally {
      setSaving(false)
    }
  }

  async function deleteSecret() {
    setSaving(true)
    setError('')
    try {
      await api(`/secrets/${encodeURIComponent(name)}`, 'DELETE')
      await queryClient.invalidateQueries({ queryKey: ['secrets', accountEmail] })
      setValue('')
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove secret')
    } finally {
      setSaving(false)
    }
  }

  const tokenClass = configured
    ? 'sentence-token configured'
    : tone === 'amber'
      ? 'sentence-token amber'
      : 'sentence-token'

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setValue('')
          setError('')
        }
      }}
    >
      <PopoverTrigger className={tokenClass}>
        {icon}
        <span>{configured ? meta.label : meta.promptLabel}</span>
        {configured && <Check size={13} aria-hidden="true" />}
      </PopoverTrigger>
      <PopoverContent className="secret-popover" side="bottom" sideOffset={8}>
        <PopoverTitle className="secret-popover-title">{meta.label}</PopoverTitle>
        <PopoverDescription className="secret-popover-desc">
          {configured && secret?.hint
            ? `Saved (${secret.hint}). Enter a new value to rotate.`
            : meta.description}
        </PopoverDescription>
        <div className="secret-popover-form">
          <Field>
            <FieldLabel>{meta.name}</FieldLabel>
            <Input
              type="password"
              autoComplete="off"
              placeholder={meta.placeholder}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void saveSecret()
                }
              }}
            />
          </Field>
          {error && (
            <p className="error secret-popover-error" role="alert">
              {error}
            </p>
          )}
          <div className="secret-popover-actions">
            <Button
              type="button"
              className="primary"
              disabled={saving || !value.trim()}
              onClick={() => void saveSecret()}
            >
              {saving ? 'Saving…' : configured ? 'Update key' : 'Save key'}
            </Button>
            {configured && (
              <Button
                type="button"
                className="icon-button"
                aria-label={`Remove ${meta.label}`}
                disabled={saving}
                onClick={() => void deleteSecret()}
              >
                <Trash2 size={14} />
              </Button>
            )}
            <PopoverClose className="secondary">Cancel</PopoverClose>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function SecretsView({
  accountEmail,
  secrets,
  busy,
  perform,
}: {
  accountEmail: string
  secrets: SecretSummary[]
  busy: boolean
  perform: (action: () => Promise<void>) => void
}) {
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const secretMap = new Map(secrets.map((item) => [item.name, item]))

  function save(name: string) {
    const value = (drafts[name] ?? '').trim()
    if (!value) return
    perform(async () => {
      await api<SecretSummary>(`/secrets/${encodeURIComponent(name)}`, 'PUT', { value })
      await queryClient.invalidateQueries({ queryKey: ['secrets', accountEmail] })
      setDrafts((current) => ({ ...current, [name]: '' }))
      setEditing(null)
    })
  }

  function remove(name: string) {
    perform(async () => {
      await api(`/secrets/${encodeURIComponent(name)}`, 'DELETE')
      await queryClient.invalidateQueries({ queryKey: ['secrets', accountEmail] })
      setEditing(null)
    })
  }

  return (
    <>
      <header className="page-heading">
        <div>
          <h1>Secrets</h1>
          <p>
            Store API keys and tokens for your coding agents. Saved values are write-only and never
            displayed in full.
          </p>
        </div>
      </header>
      <div className="secrets-grid">
        {SECRET_CATALOG.map((meta) => {
          const item = secretMap.get(meta.name)
          const configured = Boolean(item?.configured)
          const isEditing = editing === meta.name
          return (
            <article key={meta.name} className="panel secret-card">
              <div className="secret-card-head">
                <div className="secret-card-title">
                  <span className={`kit-icon ${meta.profile ?? 'shell'}`}>
                    {meta.profile ? (
                      <KitIcon id={meta.profile} size={17} />
                    ) : meta.name === 'GITHUB_TOKEN' ? (
                      <GitBranch size={17} />
                    ) : meta.name === 'GIT_SIGNING_KEY' ? (
                      <ShieldCheck size={17} />
                    ) : (
                      <KeyRound size={17} />
                    )}
                  </span>
                  <div>
                    <h2>{meta.label}</h2>
                    <code>{meta.name}</code>
                  </div>
                </div>
                <span className={`status ${configured ? 'ready' : ''}`}>
                  {configured ? 'Configured' : 'Not set'}
                </span>
              </div>
              <p>{meta.description}</p>
              {configured && item?.hint && !isEditing && (
                <div className="secret-hint-row">
                  <code>{item.hint}</code>
                  <div className="actions">
                    <Button
                      className="secondary"
                      disabled={busy}
                      onClick={() => setEditing(meta.name)}
                    >
                      Rotate
                    </Button>
                    <Button
                      className="icon-button"
                      aria-label={`Delete ${meta.label}`}
                      disabled={busy}
                      onClick={() => remove(meta.name)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
              )}
              {(!configured || isEditing) && (
                <form
                  className="secret-inline-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    save(meta.name)
                  }}
                >
                  <Field>
                    <FieldLabel>{meta.label} value</FieldLabel>
                    <Input
                      type="password"
                      autoComplete="off"
                      placeholder={meta.placeholder}
                      value={drafts[meta.name] ?? ''}
                      onChange={(event) =>
                        setDrafts((current) => ({ ...current, [meta.name]: event.target.value }))
                      }
                      required
                    />
                  </Field>
                  <div className="actions">
                    <Button
                      type="submit"
                      className="primary"
                      disabled={busy || !(drafts[meta.name] ?? '').trim()}
                    >
                      {configured ? 'Update' : 'Save'}
                    </Button>
                    {isEditing && (
                      <Button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => setEditing(null)}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </form>
              )}
            </article>
          )
        })}
      </div>
    </>
  )
}

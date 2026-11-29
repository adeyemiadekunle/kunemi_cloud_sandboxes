import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import { ArrowUpRight, Check, Clock3, Cpu, GitBranch, KeyRound, Shield } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ComputeTier, SandboxLimits, SandboxProfile, SecretSummary } from './api'
import { KitIcon } from './kit-icons'
import { secretForProfile, SecretTokenPopover } from './secrets-view'

export default function SandboxLauncher({
  accountEmail,
  secrets,
  enabledMcpCount,
  openMcp,
  initialProfile,
  profiles,
  canStop,
  limits,
  computeTiers,
  busy,
  error,
  cancel,
  launch,
}: {
  accountEmail: string
  secrets: SecretSummary[]
  enabledMcpCount: number
  openMcp: () => void
  initialProfile: string
  profiles: SandboxProfile[]
  canStop: boolean
  limits: SandboxLimits
  computeTiers: ComputeTier[]
  busy: boolean
  error?: string
  cancel: () => void
  launch: (event: FormEvent<HTMLFormElement>) => void
}) {
  const [duration, setDuration] = useState(String(limits.default_ttl_hours))
  const [customHours, setCustomHours] = useState('')
  const [timeout, setTimeoutAction] = useState(canStop ? 'stop' : 'delete')
  const [profile, setProfile] = useState(initialProfile)
  const [compute, setCompute] = useState(computeTiers[0]?.id ?? 'micro')
  const heading = useRef<HTMLHeadingElement>(null)
  const kitSectionRef = useRef<HTMLElement>(null)
  const computeSectionRef = useRef<HTMLElement>(null)
  const timeSectionRef = useRef<HTMLElement>(null)
  const summarySectionRef = useRef<HTMLElement>(null)
  useEffect(() => heading.current?.focus(), [])

  const presets = [...new Set([limits.default_ttl_hours, 4, 8, limits.max_ttl_hours])]
    .filter((hours) => hours >= limits.min_ttl_hours && hours <= limits.max_ttl_hours)
    .sort((a, b) => a - b)
  const kitLabel = profiles.find(({ id }) => id === profile)?.label ?? profile
  const selectedTier = computeTiers.find(({ id }) => id === compute)
  const displayVcpus =
    compute === (computeTiers[0]?.id ?? 'micro')
      ? limits.vcpus
      : (selectedTier?.vcpus ?? limits.vcpus)
  const displayMemory =
    compute === (computeTiers[0]?.id ?? 'micro')
      ? limits.memory_mib
      : (selectedTier?.memory_mib ?? limits.memory_mib)
  const hours = duration === 'custom' ? customHours : duration
  const durationText = hours ? `${hours} ${hours === '1' ? 'hour' : 'hours'}` : 'a custom duration'
  const secretMap = new Map(secrets.map((item) => [item.name, item]))
  const requiredSecretMeta = secretForProfile(profile)
  const fallbackProviderSecret =
    profile === 'opencode'
      ? ['OPENCODE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']
          .map((name) => secretMap.get(name))
          .find((item) => item?.configured)
      : undefined
  const requiredSecret =
    fallbackProviderSecret ??
    (requiredSecretMeta ? secretMap.get(requiredSecretMeta.name) : undefined)
  const missingSecret = Boolean(requiredSecretMeta && !requiredSecret?.configured)

  return (
    <>
      <header className="page-heading">
        <div>
          <h1 id="launch-title" ref={heading} tabIndex={-1}>
            New sandbox
          </h1>
          <p>Welcome to Kunemi Cloud — configure an isolated workspace for your agent.</p>
        </div>
      </header>
      <div className="launch-sentence">
        <p>
          Launch{' '}
          <button
            type="button"
            className="sentence-token"
            onClick={() => kitSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
          >
            <KitIcon id={profile} size={15} /> {kitLabel}
          </button>
          {requiredSecretMeta && (
            <>
              {' '}
              with{' '}
              <SecretTokenPopover
                name={requiredSecret?.name ?? requiredSecretMeta.name}
                secret={requiredSecret}
                accountEmail={accountEmail}
                icon={<KeyRound size={14} aria-hidden="true" />}
              />
            </>
          )}
        </p>
        <p>
          It&apos;ll run in a sandbox with{' '}
          <button
            type="button"
            className="sentence-token"
            onClick={() => summarySectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
          >
            Gateway policy
          </button>
          ,{' '}
          <button
            type="button"
            className={`sentence-token${enabledMcpCount > 0 ? ' configured' : ''}`}
            onClick={openMcp}
          >
            {enabledMcpCount > 0
              ? `${enabledMcpCount} MCP ${enabledMcpCount === 1 ? 'tool' : 'tools'}`
              : 'no tools added'}
          </button>
          , on{' '}
          <button
            type="button"
            className="sentence-token"
            onClick={() => computeSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
          >
            {selectedTier
              ? `${selectedTier.label.toLowerCase()} compute`
              : `${displayVcpus} vCPU · ${displayMemory} MiB`}
          </button>
          , and{' '}
          <button
            type="button"
            className="sentence-token"
            onClick={() => timeSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
          >
            {timeout === 'stop' ? 'stops' : 'deletes'} after {durationText}
          </button>
          .
          <span className="sentence-rate-pill">
            <Clock3 size={13} /> OpenShell isolated runtime
          </span>
        </p>
        <div className="launcher-extras">
          <span>
            Add{' '}
            <SecretTokenPopover
              name="GITHUB_TOKEN"
              secret={secretMap.get('GITHUB_TOKEN')}
              accountEmail={accountEmail}
              icon={<GitBranch size={14} aria-hidden="true" />}
              tone="neutral"
            />{' '}
            for repo access
          </span>
          <span>
            Add{' '}
            <SecretTokenPopover
              name="GIT_SIGNING_KEY"
              secret={secretMap.get('GIT_SIGNING_KEY')}
              accountEmail={accountEmail}
              icon={<KeyRound size={14} aria-hidden="true" />}
              tone="neutral"
            />{' '}
            to sign commits
          </span>
        </div>
      </div>
      <form onSubmit={launch} className="launch-layout" aria-labelledby="launch-title">
        <div className="grid gap-4">
          <section className="panel launch-section" ref={kitSectionRef}>
            <div className="launch-section-head">
              <h2 id="launcher-kit">Kits</h2>
            </div>
            <RadioGroup
              aria-labelledby="launcher-kit"
              className="launch-agent-grid"
              name="profile"
              required
              value={profile}
              onValueChange={(value) => value && setProfile(value)}
            >
              {profiles.map(({ id, label }) => (
                <Radio className="choice kit-choice" key={id} value={id}>
                  <span className={`kit-icon ${id}`}>
                    <KitIcon id={id} size={16} />
                  </span>
                  <span>{label}</span>
                  <Check size={14} className="kit-check" aria-hidden="true" />
                </Radio>
              ))}
            </RadioGroup>
            <Field>
              <FieldLabel>Sandbox name</FieldLabel>
              <Input name="label" placeholder="e.g. payments-refactor" required maxLength={40} />
            </Field>
            <Field>
              <FieldLabel>Git repository (optional)</FieldLabel>
              <Input
                name="repo_url"
                type="url"
                placeholder="https://github.com/owner/repo"
                maxLength={512}
              />
            </Field>
          </section>
          {computeTiers.length > 0 && (
            <section className="panel launch-section" ref={computeSectionRef}>
              <div className="launch-section-head">
                <h2 id="launch-compute">Compute</h2>
              </div>
              <RadioGroup
                aria-labelledby="launch-compute"
                className="compute-grid"
                name="compute"
                value={compute}
                onValueChange={(value) => value && setCompute(value)}
              >
                {computeTiers.map((tier) => (
                  <Radio className="choice compute-card" key={tier.id} value={tier.id}>
                    <div className="compute-card-head">
                      <strong>{tier.label}</strong>
                      <Check size={14} className="kit-check" aria-hidden="true" />
                    </div>
                    <span className="compute-card-desc">{tier.description}</span>
                    <code className="compute-card-spec">
                      {tier.vcpus} vCPU ·{' '}
                      {tier.memory_mib >= 1024
                        ? `${tier.memory_mib / 1024} GB`
                        : `${tier.memory_mib} MiB`}
                    </code>
                  </Radio>
                ))}
              </RadioGroup>
            </section>
          )}
          <section className="panel launch-section" ref={timeSectionRef}>
            <div className="launch-section-head">
              <h2 id="launch-duration">Run time</h2>
            </div>
            <div className="grid gap-2">
              <span className="launcher-label">Run for</span>
              <RadioGroup
                className="launch-options"
                aria-labelledby="launch-duration"
                name="duration"
                required
                value={duration}
                onValueChange={(value) => value && setDuration(value)}
              >
                {presets.map((presetHours) => (
                  <Radio
                    className="choice time-choice"
                    key={presetHours}
                    value={String(presetHours)}
                  >
                    {presetHours} {presetHours === 1 ? 'hour' : 'hours'}
                  </Radio>
                ))}
                <Radio className="choice time-choice" value="custom">
                  Custom
                </Radio>
              </RadioGroup>
            </div>
            {duration === 'custom' && (
              <Field>
                <FieldLabel>
                  Hours ({limits.min_ttl_hours}–{limits.max_ttl_hours})
                </FieldLabel>
                <Input
                  name="ttl_hours"
                  type="number"
                  min={limits.min_ttl_hours}
                  max={limits.max_ttl_hours}
                  step={1}
                  value={customHours}
                  onChange={(event) => setCustomHours(event.target.value)}
                  required
                />
              </Field>
            )}
            {canStop && (
              <div className="grid gap-2">
                <h3 className="launcher-label" id="launch-timeout">
                  When the time is up
                </h3>
                <RadioGroup
                  className="launch-options"
                  aria-labelledby="launch-timeout"
                  name="on_timeout"
                  value={timeout}
                  onValueChange={(value) => value && setTimeoutAction(value)}
                >
                  <Radio className="choice time-choice" value="stop">
                    Stop and keep files
                  </Radio>
                  <Radio className="choice time-choice" value="delete">
                    Delete sandbox
                  </Radio>
                </RadioGroup>
              </div>
            )}
            <p className="launcher-note" aria-live="polite">
              {timeout === 'stop'
                ? 'Running processes end and the workspace stays saved.'
                : 'The sandbox and its files are deleted when the time is up.'}
            </p>
          </section>
        </div>
        <section
          className="panel launch-review"
          aria-labelledby="launch-review-title"
          ref={summarySectionRef}
        >
          <h2 id="launch-review-title">Run summary</h2>
          <div className="launch-review-kit">
            <span className={`kit-icon ${profile}`}>
              <KitIcon id={profile} size={20} />
            </span>
            <strong>{kitLabel}</strong>
          </div>
          <dl className="launcher-summary">
            <div>
              <dt>
                <Cpu size={15} /> Compute
              </dt>
              <dd>
                {displayVcpus} vCPU · {displayMemory} MiB RAM
              </dd>
            </div>
            <div>
              <dt>
                <Clock3 size={15} /> Run time
              </dt>
              <dd>{hours ? `${hours} ${hours === '1' ? 'hour' : 'hours'}` : 'Set a duration'}</dd>
            </div>
            <div>
              <dt>
                <Shield size={15} /> Network
              </dt>
              <dd>Gateway policy</dd>
            </div>
            {requiredSecretMeta && (
              <div>
                <dt>
                  <KeyRound size={15} /> {requiredSecretMeta.label}
                </dt>
                <dd>
                  {requiredSecret?.configured ? (requiredSecret.hint ?? 'Configured') : 'Not set'}
                </dd>
              </div>
            )}
          </dl>
          {requiredSecretMeta && missingSecret && (
            <p className="error" role="status">
              Save <strong>{requiredSecretMeta.promptLabel}</strong> above (or in{' '}
              <strong>Secrets</strong>) before launching {kitLabel}.
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="launch-actions">
            <Button type="submit" className="primary" disabled={busy || missingSecret}>
              {busy ? 'Launching…' : 'Launch'} <ArrowUpRight size={16} />
            </Button>
            <Button type="button" className="secondary" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
          </div>
        </section>
      </form>
    </>
  )
}

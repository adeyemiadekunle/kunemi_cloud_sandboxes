import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import { ArrowRight, Clock3, Cpu, Shield, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { SandboxLimits, SandboxProfile } from './api'

export default function SandboxLauncher({
  initialProfile,
  kitIcon,
  profiles,
  canStop,
  limits,
  busy,
  error,
  cancel,
  launch,
}: {
  initialProfile: string
  kitIcon: (id: string) => LucideIcon
  profiles: SandboxProfile[]
  canStop: boolean
  limits: SandboxLimits
  busy: boolean
  error?: string
  cancel: () => void
  launch: (event: FormEvent<HTMLFormElement>) => void
}) {
  const [duration, setDuration] = useState(String(limits.default_ttl_hours))
  const [customHours, setCustomHours] = useState('')
  const [timeout, setTimeoutAction] = useState(canStop ? 'stop' : 'delete')
  const [profile, setProfile] = useState(initialProfile)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  const presets = [...new Set([limits.default_ttl_hours, 4, 8, limits.max_ttl_hours])]
    .filter((hours) => hours >= limits.min_ttl_hours && hours <= limits.max_ttl_hours)
    .sort((a, b) => a - b)
  const kitLabel = profiles.find(({ id }) => id === profile)?.label
  const AgentIcon = kitIcon(profile)
  const hours = duration === 'custom' ? customHours : duration

  return (
    <>
      <header className="page-heading">
        <div>
          <h1 id="launch-title" ref={heading} tabIndex={-1}>
            New sandbox
          </h1>
          <p>Choose an agent and set how long its workspace should run.</p>
        </div>
      </header>
      <form onSubmit={launch} className="launch-layout" aria-labelledby="launch-title">
        <div className="grid gap-4">
          <section className="panel launch-section">
            <h2 id="launcher-kit">Agent kit</h2>
            <RadioGroup
              aria-labelledby="launcher-kit"
              className="launch-agent-grid"
              name="profile"
              required
              value={profile}
              onValueChange={(value) => value && setProfile(value)}
            >
              {profiles.map(({ id, label }) => {
                const Icon = kitIcon(id)
                return (
                  <Radio className="choice kit-choice flex items-center gap-2" key={id} value={id}>
                    <span className={`kit-icon ${id}`}>
                      <Icon size={18} />
                    </span>
                    {label}
                  </Radio>
                )
              })}
            </RadioGroup>
            <label className="grid gap-2">
              Sandbox name
              <Input name="label" placeholder="e.g. payments-refactor" required maxLength={40} />
            </label>
          </section>
          <section className="panel launch-section">
            <h2 id="launch-duration">Run time</h2>
            <RadioGroup
              className="launch-options"
              aria-labelledby="launch-duration"
              name="duration"
              required
              value={duration}
              onValueChange={(value) => value && setDuration(value)}
            >
              {presets.map((hours) => (
                <Radio className="choice time-choice" key={hours} value={String(hours)}>
                  {hours} {hours === 1 ? 'hour' : 'hours'}
                </Radio>
              ))}
              <Radio className="choice time-choice" value="custom">
                Custom
              </Radio>
            </RadioGroup>
            {duration === 'custom' && (
              <label className="grid gap-2">
                Hours ({limits.min_ttl_hours}–{limits.max_ttl_hours})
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
              </label>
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
        <section className="panel launch-review" aria-labelledby="launch-review-title">
          <h2 id="launch-review-title">Run summary</h2>
          <div className="launch-review-kit">
            <span className={`kit-icon ${profile}`}>
              <AgentIcon size={21} />
            </span>
            <strong>{kitLabel}</strong>
          </div>
          <dl className="launcher-summary grid gap-3">
            <div>
              <dt>
                <Cpu size={15} /> Compute
              </dt>
              <dd>
                {limits.vcpus} vCPU · {limits.memory_mib} MiB RAM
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
          </dl>
          {profile !== 'shell' && (
            <p className="launcher-note">Configure agent credentials in the sandbox terminal.</p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="launch-actions">
            <Button type="submit" className="primary" disabled={busy}>
              {busy ? 'Launching…' : 'Launch'} <ArrowRight size={16} />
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

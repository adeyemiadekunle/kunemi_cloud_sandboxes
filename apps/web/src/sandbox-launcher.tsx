import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import { Input } from '@ui-sdk/react/input'
import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import { ArrowRight, Cpu, LockKeyhole, Shield, X, type LucideIcon } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { SandboxLimits, SandboxProfile } from './api'

export default function LaunchDialog({
  initialProfile,
  kitIcon,
  profiles,
  canStop,
  limits,
  busy,
  error,
  close,
  launch,
}: {
  initialProfile: string
  kitIcon: (id: string) => LucideIcon
  profiles: SandboxProfile[]
  canStop: boolean
  limits: SandboxLimits
  busy: boolean
  error?: string
  close: () => void
  launch: (event: FormEvent<HTMLFormElement>) => void
}) {
  const [duration, setDuration] = useState(String(limits.default_ttl_hours))
  const [timeout, setTimeoutAction] = useState(canStop ? 'stop' : 'delete')
  const [profile, setProfile] = useState(initialProfile)
  const presets = [...new Set([limits.default_ttl_hours, 4, 8, limits.max_ttl_hours])]
    .filter((hours) => hours >= limits.min_ttl_hours && hours <= limits.max_ttl_hours)
    .sort((a, b) => a - b)

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (!open && busy) details.cancel()
        else if (!open) close()
      }}
    >
      <DialogBackdrop className="launch-backdrop" />
      <DialogContent className="launch-dialog">
        <div className="dialog-head">
          <div>
            <DialogTitle>New sandbox</DialogTitle>
            <DialogDescription>
              Choose an agent, then configure how its workspace runs.
            </DialogDescription>
          </div>
          <DialogClose className="icon-button" aria-label="Close launcher" disabled={busy}>
            <X size={18} />
          </DialogClose>
        </div>
        <form onSubmit={launch} className="grid gap-5">
          <div className="grid gap-2">
            <div className="launcher-label" id="launcher-kit">
              Agent kit
            </div>
            <RadioGroup
              aria-labelledby="launcher-kit"
              className="grid grid-cols-2 gap-2"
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
          </div>
          <label className="grid gap-2">
            Sandbox name
            <Input name="label" placeholder="e.g. payments-refactor" required maxLength={40} />
          </label>
          <div className="grid gap-2">
            <div className="launcher-label" id="launch-duration">
              Run time
            </div>
            <RadioGroup
              className="flex flex-wrap gap-2"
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
                  required
                />
              </label>
            )}
          </div>
          {canStop && (
            <div className="grid gap-2">
              <div className="launcher-label" id="launch-timeout">
                On timeout
              </div>
              <RadioGroup
                className="flex flex-wrap gap-2"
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
              ? 'At the deadline, running processes end and the workspace stays saved.'
              : 'At the deadline, the sandbox and its files are deleted.'}
          </p>
          <dl className="launcher-summary grid gap-2">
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
                <Shield size={15} /> Network
              </dt>
              <dd>Gateway policy</dd>
            </div>
            {profile !== 'shell' && (
              <div>
                <dt>
                  <LockKeyhole size={15} /> Credentials
                </dt>
                <dd>Configure in the sandbox</dd>
              </div>
            )}
          </dl>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <DialogClose className="secondary" disabled={busy}>
              Cancel
            </DialogClose>
            <Button type="submit" className="primary" disabled={busy}>
              {busy ? 'Launching…' : 'Launch'} <ArrowRight size={16} />
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

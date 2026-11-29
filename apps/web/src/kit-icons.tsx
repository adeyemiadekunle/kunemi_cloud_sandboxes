import { Terminal } from 'lucide-react'

export function SquarePaddingLeft({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 7v10" />
    </svg>
  )
}

export function SquarePaddingRight({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 7v10" />
    </svg>
  )
}

export function KitIcon({ id, size = 18 }: { id: string; size?: number }) {
  switch (id) {
    case 'claude':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 2.5v19M2.5 12h19M5.2 5.2l13.6 13.6M18.8 5.2 5.2 18.8M8.3 3.2l7.4 17.6M20.8 8.3 3.2 15.7" />
        </svg>
      )
    case 'codex':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3a4.5 4.5 0 0 1 4.2 2.9A4.5 4.5 0 0 1 20 10.2a4.5 4.5 0 0 1-1.3 5.5A4.5 4.5 0 0 1 14 21a4.5 4.5 0 0 1-4.2-2.9A4.5 4.5 0 0 1 6 13.8a4.5 4.5 0 0 1 1.3-5.5A4.5 4.5 0 0 1 12 3Z" />
          <polygon points="12 8.2 15.3 10.1 15.3 13.9 12 15.8 8.7 13.9 8.7 10.1" />
        </svg>
      )
    case 'antigravity':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M5 19.5c2.2-6.2 4.5-15 7-15s4.8 8.8 7 15" />
          <path d="M8.5 13.8c2.2-1.4 4.8-1.4 7 0" />
        </svg>
      )
    case 'opencode':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4.5" y="3.5" width="15" height="17" rx="2.5" />
          <rect x="8.5" y="8" width="7" height="8" rx="1" fill="currentColor" fillOpacity="0.22" />
        </svg>
      )
    default:
      return <Terminal size={size} aria-hidden="true" />
  }
}

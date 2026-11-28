import { Button } from '@ui-sdk/react/button'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef, useState } from 'react'

type Connection = 'connecting' | 'connected' | 'closed' | 'error'

export default function BrowserTerminal({ id, onDetach }: { id: string; onDetach: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const [connection, setConnection] = useState<Connection>('connecting')
  const [message, setMessage] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const element = container.current
    if (!element) return

    const emulator = new Terminal({
      cols: 80,
      rows: 24,
      cursorBlink: true,
      scrollback: 2000,
      screenReaderMode: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      theme: {
        background: '#141a20',
        foreground: '#ebeee9',
        cursor: '#b8f16e',
        selectionBackground: '#354a38',
        green: '#b8f16e',
        brightGreen: '#d6ffab',
      },
    })
    const fit = new FitAddon()
    emulator.loadAddon(fit)
    emulator.open(element)

    const url = new URL(`/api/sandboxes/${encodeURIComponent(id)}/terminal`, window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    const encoder = new TextEncoder()
    let previousSize = ''

    const resize = () => {
      fit.fit()
      const nextSize = JSON.stringify({
        cols: Math.min(512, emulator.cols),
        rows: Math.min(512, emulator.rows),
      })
      if (socket.readyState === WebSocket.OPEN && nextSize !== previousSize) {
        socket.send(nextSize)
        previousSize = nextSize
      }
    }

    const send = (bytes: Uint8Array) => {
      if (socket.readyState !== WebSocket.OPEN) return
      if (socket.bufferedAmount + bytes.byteLength > 256 * 1024) {
        socket.close(1000, 'Too much input pending')
        return
      }
      for (let index = 0; index < bytes.length; index += 4096) {
        socket.send(bytes.slice(index, index + 4096))
      }
    }
    const input = emulator.onData((data) => send(encoder.encode(data)))
    const binary = emulator.onBinary((data) =>
      send(Uint8Array.from(data, (char) => char.charCodeAt(0))),
    )
    const observer = new ResizeObserver(resize)

    socket.onopen = () => {
      setConnection('connected')
      resize()
      emulator.focus()
    }
    socket.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (event.data instanceof ArrayBuffer) emulator.write(new Uint8Array(event.data))
    }
    socket.onerror = () => {
      setConnection('error')
      setMessage('Could not connect. Check the sandbox status and try again.')
    }
    socket.onclose = ({ code, reason }) => {
      setConnection(code === 1000 ? 'closed' : 'error')
      setMessage(
        reason ||
          (code === 1006
            ? 'The terminal connection dropped. Check the sandbox and reconnect.'
            : 'The terminal session ended.'),
      )
    }

    observer.observe(element)
    return () => {
      observer.disconnect()
      input.dispose()
      binary.dispose()
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null
      socket.close()
      emulator.dispose()
    }
  }, [id, attempt])

  return (
    <section className="terminal-panel" aria-label="Interactive terminal">
      <div className="terminal-bar">
        <span className={`terminal-connection ${connection}`} role="status">
          {connection === 'connecting'
            ? 'Connecting'
            : connection === 'connected'
              ? 'Connected'
              : 'Disconnected'}
        </span>
        <div>
          {(connection === 'closed' || connection === 'error') && (
            <Button
              className="terminal-action"
              onClick={() => {
                setMessage('')
                setConnection('connecting')
                setAttempt(attempt + 1)
              }}
            >
              Reconnect
            </Button>
          )}
          <Button className="terminal-action" onClick={onDetach}>
            Detach
          </Button>
        </div>
      </div>
      {message && <p className="terminal-message">{message}</p>}
      <div className="terminal-viewport" ref={container} />
    </section>
  )
}

import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { ProProvider, usePro } from './context/ProContext'
import { detectSecrets, redactText, type CustomRule, type RedactionMatch } from './utils/redactor'
import {
  exportSanitizedImage,
  exportSanitizedPdf,
  renderImageFile,
  renderPdfPage,
  downloadBlob,
  type CanvasRect,
} from './utils/fileProcessor'

declare global {
  interface Window {
    PaystackPop?: {
      setup: (options: {
        key: string
        email: string
        amount: number
        currency: string
        ref: string
        callback: (response: { reference: string }) => void
        onClose: () => void
      }) => { openIframe: () => void }
    }
  }
}

type InputMode = 'text' | 'file'
type FileKind = 'text' | 'image' | 'pdf' | null

function AppShell() {
  const pro = usePro()
  const [inputMode, setInputMode] = useState<InputMode>('text')
  const [text, setText] = useState('')
  const [matches, setMatches] = useState<RedactionMatch[]>([])
  const [pricingOpen, setPricingOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [fileKind, setFileKind] = useState<FileKind>(null)
  const [pdfText, setPdfText] = useState('')
  const [pdfPageCount, setPdfPageCount] = useState(1)
  const [pdfPage, setPdfPage] = useState(1)
  const [rects, setRects] = useState<Record<number, CanvasRect[]>>({})
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null)
  const [dragPreview, setDragPreview] = useState<CanvasRect | null>(null)
  const [restoreValue, setRestoreValue] = useState('')
  const [purchaseMessage, setPurchaseMessage] = useState('')
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    setMatches(detectSecrets(text, pro.customRules))
  }, [text, pro.customRules])

  const output = redactText(text, matches)

  const addRect = useCallback((rect: CanvasRect) => {
    if (fileKind === 'pdf') {
      setRects((current) => ({
        ...current,
        [pdfPage]: [...(current[pdfPage] || []), { ...rect, page: pdfPage }],
      }))
    } else {
      setRects((current) => ({
        ...current,
        1: [...(current[1] || []), rect],
      }))
    }
  }, [fileKind, pdfPage])

  const canvasPoint = (event: MouseEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget
    const bounds = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - bounds.left) * (canvas.width / bounds.width),
      y: (event.clientY - bounds.top) * (canvas.height / bounds.height),
    }
  }

  const handleCanvasDown = (event: MouseEvent<HTMLCanvasElement>) => {
    const point = canvasPoint(event)
    setDragStart(point)
  }

  const handleCanvasMove = (event: MouseEvent<HTMLCanvasElement>) => {
    if (!dragStart) return
    const point = canvasPoint(event)
    setDragPreview({
      x: Math.min(dragStart.x, point.x),
      y: Math.min(dragStart.y, point.y),
      width: Math.abs(point.x - dragStart.x),
      height: Math.abs(point.y - dragStart.y),
    })
  }

  const handleCanvasUp = (event: MouseEvent<HTMLCanvasElement>) => {
    if (!dragStart) return
    const point = canvasPoint(event)
    const rect = {
      x: Math.min(dragStart.x, point.x),
      y: Math.min(dragStart.y, point.y),
      width: Math.abs(point.x - dragStart.x),
      height: Math.abs(point.y - dragStart.y),
    }
    if (rect.width > 4 && rect.height > 4) addRect(rect)
    setDragStart(null)
    setDragPreview(null)
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || (!rects[pdfPage]?.length && !dragPreview)) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#000'
    for (const rect of rects[pdfPage] || []) ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
    if (dragPreview) ctx.fillRect(dragPreview.x, dragPreview.y, dragPreview.width, dragPreview.height)
  }, [rects, dragPreview, pdfPage])

  useEffect(() => {
    if (!file || !canvasRef.current) return
    if (fileKind === 'image') {
      renderImageFile(file, canvasRef.current).catch(() => setFileKind(null))
      setRects({})
    }
  }, [file, fileKind])

  useEffect(() => {
    if (!file || fileKind !== 'pdf' || !canvasRef.current) return
    renderPdfPage(file, pdfPage, canvasRef.current).then((result) => {
      setPdfPageCount(result.pageCount)
      setPdfText(result.text)
      setMatches(detectSecrets(result.text, pro.customRules))
    })
  }, [file, fileKind, pdfPage, pro.customRules])

  const processFile = async (incoming: File) => {
    if (!pro.consumeFileRedaction()) {
      setPricingOpen(true)
      return
    }
    setFile(incoming)
    const extension = incoming.name.split('.').pop()?.toLowerCase()
    if (incoming.type.startsWith('image/') || ['png', 'jpg', 'jpeg'].includes(extension || '')) {
      setFileKind('image')
    } else if (incoming.type === 'application/pdf' || extension === 'pdf') {
      setFileKind('pdf')
      setPdfPage(1)
      setRects({})
    } else {
      setFileKind('text')
      const contents = await incoming.text()
      setText(contents)
      setInputMode('text')
    }
  }

  const handleDropFiles = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    if (files.length > 1 && !pro.isPro) {
      setPricingOpen(true)
      return
    }
    if (files[0]) await processFile(files[0])
  }

  const copyOutput = async () => {
    await navigator.clipboard.writeText(output)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  const downloadText = () => {
    const blob = new Blob([output], { type: 'text/plain;charset=utf-8' })
    downloadBlob(blob, (file?.name || 'redacted-output.txt').replace(/\.[^.]+$/, '') + '-redacted.txt')
  }

  const toggleMatch = (id: string) => {
    setMatches((current) => current.map((match) =>
      match.id === id ? { ...match, enabled: !match.enabled } : match,
    ))
  }

  const loadPaystack = () =>
    new Promise<void>((resolve, reject) => {
      if (window.PaystackPop) return resolve()
      const script = document.querySelector<HTMLScriptElement>('script[data-paystack]')
      if (script) {
        script.addEventListener('load', () => resolve(), { once: true })
        return
      }
      const element = document.createElement('script')
      element.src = 'https://js.paystack.co/v1/inline.js'
      element.dataset.paystack = 'true'
      element.onload = () => resolve()
      element.onerror = () => reject(new Error('Could not load Paystack'))
      document.head.appendChild(element)
    })

  const startCheckout = async () => {
    await loadPaystack()
    const publicKey = import.meta.env.VITE_PAYSTACK_PUBLIC_KEY
    if (!publicKey || !window.PaystackPop) {
      setPurchaseMessage('Add VITE_PAYSTACK_PUBLIC_KEY in your environment to enable checkout.')
      return
    }
    const email = window.prompt('Enter the email for your Paystack receipt:')
    if (!email) return
    const handler = window.PaystackPop.setup({
      key: publicKey,
      email,
      amount: 900 * 100,
      currency: 'USD',
      ref: `SECRET_RED_${Date.now()}`,
      callback: async (response) => {
        await verifyReference(response.reference)
      },
      onClose: () => undefined,
    })
    handler.openIframe()
  }

  const verifyReference = async (reference: string) => {
    setPurchaseMessage('Verifying purchase...')
    try {
      const response = await fetch('/api/verify-paystack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference }),
      })
      const result = await response.json() as { token?: string; error?: string }
      if (!response.ok || !result.token) throw new Error(result.error || 'Verification failed')
      pro.activatePro(result.token)
      setPurchaseMessage('Pro unlocked on this browser.')
    } catch (error) {
      setPurchaseMessage(error instanceof Error ? error.message : 'Verification failed')
    }
  }

  const exportFile = async () => {
    if (!file) return
    if (fileKind === 'image' && canvasRef.current) {
      await exportSanitizedImage(canvasRef.current, file.name)
    } else if (fileKind === 'pdf') {
      await exportSanitizedPdf(file, rects)
    }
  }

  const updateCustomRule = (id: string, patch: Partial<CustomRule>) => {
    pro.setCustomRules(pro.customRules.map((rule) => rule.id === id ? { ...rule, ...patch } : rule))
  }

  const addCustomRule = () => {
    if (!pro.isPro) {
      setSettingsOpen(false)
      setPricingOpen(true)
      return
    }
    pro.setCustomRules([
      ...pro.customRules,
      { id: crypto.randomUUID(), name: 'My Rule', pattern: '', enabled: true },
    ])
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">S</span><span>Secret Redactor</span></div>
        <div className="privacy-badge"><span className="status-dot" />100% Local — Zero bytes leave your browser</div>
        <div className="header-actions">
          <button className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="Custom rules">Sliders</button>
          {pro.isPro
            ? <button className="pro-button" onClick={pro.deactivatePro}>Pro active</button>
            : <button className="unlock-button" onClick={() => setPricingOpen(true)}>Unlock Pro</button>}
        </div>
      </header>

      <main className="workspace">
        <section className="editor-panel">
          <div className="mode-tabs">
            <button className={inputMode === 'text' ? 'active' : ''} onClick={() => setInputMode('text')}>Paste text</button>
            <button className={inputMode === 'file' ? 'active' : ''} onClick={() => setInputMode('file')}>Upload file</button>
          </div>

          {inputMode === 'text' ? (
            <div className="text-layout">
              <div className="text-pane">
                <label>Original</label>
                <textarea
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder={'Paste logs, JSON, environment variables, or any text...\n\nEverything stays in this browser.'}
                  spellCheck={false}
                />
              </div>
              <div className="text-pane">
                <div className="pane-heading">
                  <label>Redacted preview</label>
                  <div>
                    <button className="small-button" onClick={copyOutput}>{copied ? 'Copied' : 'Copy'}</button>
                    <button className="small-button" onClick={downloadText}>Download</button>
                  </div>
                </div>
                <pre>{output}</pre>
              </div>
            </div>
          ) : (
            <div className="file-layout">
              <div
                className="dropzone"
                onDragOver={(event) => event.preventDefault()}
                onDrop={handleDropFiles}
              >
                <input
                  type="file"
                  accept=".txt,.log,.json,.csv,.env,.png,.jpg,.jpeg,.pdf"
                  multiple
                  onChange={(event) => {
                    const incoming = Array.from(event.target.files || [])
                    if (incoming.length > 1 && !pro.isPro) setPricingOpen(true)
                    else if (incoming[0]) void processFile(incoming[0])
                  }}
                />
                <div className="drop-icon">↑</div>
                <strong>Drop files here</strong>
                <span>TXT, LOG, JSON, CSV, ENV, PNG, JPG, or PDF</span>
              </div>

              {file && (fileKind === 'image' || fileKind === 'pdf') && (
                <div className="canvas-panel">
                  <div className="canvas-toolbar">
                    <span>{file.name}</span>
                    {fileKind === 'pdf' && (
                      <div>
                        <button className="small-button" disabled={pdfPage <= 1} onClick={() => setPdfPage((page) => page - 1)}>Previous</button>
                        <span>{pdfPage} / {pdfPageCount}</span>
                        <button className="small-button" disabled={pdfPage >= pdfPageCount} onClick={() => setPdfPage((page) => page + 1)}>Next</button>
                      </div>
                    )}
                    <button className="small-button" onClick={() => setRects((current) => ({ ...current, [fileKind === 'pdf' ? pdfPage : 1]: [] }))}>Clear boxes</button>
                    <button className="small-button accent" onClick={exportFile}>Export sanitized</button>
                  </div>
                  <div className="canvas-wrap">
                    <canvas
                      ref={canvasRef}
                      onMouseDown={handleCanvasDown}
                      onMouseMove={handleCanvasMove}
                      onMouseUp={handleCanvasUp}
                      onMouseLeave={() => dragStart && setDragStart(null)}
                    />
                  </div>
                </div>
              )}

              {fileKind === 'text' && (
                <div className="text-layout compact">
                  <div className="text-pane"><label>Original</label><pre>{text}</pre></div>
                  <div className="text-pane"><label>Redacted</label><pre>{output}</pre></div>
                </div>
              )}
            </div>
          )}
        </section>

        <aside className="sidebar">
          <div className="sidebar-heading">
            <div><span>Detected</span><strong>{matches.filter((match) => match.enabled).length}</strong></div>
            <span className="usage">{pro.isPro ? 'Unlimited' : `${Math.max(0, 2 - pro.fileCountToday)} file uses left`}</span>
          </div>
          <div className="match-list">
            {matches.length === 0 ? (
              <div className="empty-state"><span>✓</span><strong>No matches found</strong><small>Results update instantly</small></div>
            ) : matches.map((match) => (
              <label className="match-row" key={match.id}>
                <input type="checkbox" checked={match.enabled} onChange={() => toggleMatch(match.id)} />
                <div>
                  <span className="match-type">{match.type}</span>
                  <code>{match.value.length > 42 ? match.value.slice(0, 42) + '…' : match.value}</code>
                </div>
              </label>
            ))}
          </div>
        </aside>
      </main>

      {pricingOpen && (
        <div className="modal-backdrop" onMouseDown={() => setPricingOpen(false)}>
          <div className="modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setPricingOpen(false)}>×</button>
            <div className="plan-badge">Lifetime unlock</div>
            <h2>Upgrade to Secret Redactor Pro</h2>
            <p className="plan-price">$9 <span>USD — one time</span></p>
            <p className="currency-note">Paystack may display or convert to your local currency at checkout.</p>
            <ul>
              <li>Unlimited file redactions</li>
              <li>Batch file processing</li>
              <li>Multi-page PDF exports</li>
              <li>Custom saved regex rules</li>
            </ul>
            <button className="checkout-button" onClick={startCheckout}>Unlock for $9</button>
            <div className="restore">
              <label>Restore purchase</label>
              <div>
                <input
                  value={restoreValue}
                  onChange={(event) => setRestoreValue(event.target.value)}
                  placeholder="Paystack transaction reference"
                />
                <button onClick={() => restoreValue && verifyReference(restoreValue)}>Restore</button>
              </div>
            </div>
            {purchaseMessage && <p className="purchase-message">{purchaseMessage}</p>}
          </div>
        </div>
      )}

      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <div className="modal settings-modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setSettingsOpen(false)}>×</button>
            <h2>Custom regex rules</h2>
            <p>Saved only in this browser’s localStorage.</p>
            {pro.customRules.map((rule) => (
              <div className="rule-row" key={rule.id}>
                <input
                  aria-label="Rule name"
                  value={rule.name}
                  onChange={(event) => updateCustomRule(rule.id, { name: event.target.value })}
                />
                <input
                  aria-label="Regex pattern"
                  value={rule.pattern}
                  onChange={(event) => updateCustomRule(rule.id, { pattern: event.target.value })}
                  placeholder="Regular expression"
                />
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(event) => updateCustomRule(rule.id, { enabled: event.target.checked })}
                />
              </div>
            ))}
            <button className="checkout-button" onClick={addCustomRule}>Add custom rule</button>
            {pro.isPro && pro.customRules.length > 0 && (
              <button className="clear-rules" onClick={() => pro.setCustomRules([])}>Clear all rules</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default function App() {
  return <ProProvider><AppShell /></ProProvider>
}

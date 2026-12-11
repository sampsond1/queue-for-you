import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { QRCodeSVG } from 'qrcode.react'
import { hasSupabaseConfig, supabase } from './lib/supabase'
import { homePath, isAppPath, publicQueueIdFromPath, queuePath } from './lib/paths'
import GuestPage from './GuestPage'
import LandingPage from './LandingPage'
import './App.css'

type QueueStatus = 'open' | 'scheduled' | 'closed' | 'expired'
type Queue = {
  id: string
  public_id: string
  title: string
  status: QueueStatus
  created_at: string
  starts_at: string
  expires_at: string
  closed_at: string | null
}
type QueueEntry = {
  id: string
  queue_id: string
  display_name: string
  status: 'waiting' | 'completed' | 'cancelled' | 'removed'
  order_key: number
  created_at: string
}

function displayStatus(queue: Queue): QueueStatus {
  if (queue.status !== 'open') return queue.status
  if (Date.parse(queue.expires_at) <= Date.now()) return 'expired'
  if (Date.parse(queue.starts_at) > Date.now()) return 'scheduled'
  return 'open'
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function dateTimeInputValue(value: Date) {
  if (!Number.isFinite(value.getTime())) return ''
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function App() {
  const [publicQueueId, setPublicQueueId] = useState(() => publicQueueIdFromPath(window.location.pathname))
  const [isApp, setIsApp] = useState(() => isAppPath(window.location.pathname))
  const [session, setSession] = useState<Session | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [authMode, setAuthMode] = useState<'sign-in' | 'sign-up'>('sign-in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [queues, setQueues] = useState<Queue[]>([])
  const [entries, setEntries] = useState<QueueEntry[]>([])
  const [newTitle, setNewTitle] = useState('')
  const [manualGuestName, setManualGuestName] = useState('')
  const [startsAt, setStartsAt] = useState(() => dateTimeInputValue(new Date()))
  const [expiresAt, setExpiresAt] = useState(() => dateTimeInputValue(new Date(Date.now() + 24 * 60 * 60 * 1000)))
  const [startTimeEdited, setStartTimeEdited] = useState(false)
  const [endTimeEdited, setEndTimeEdited] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [selectedQueueId, setSelectedQueueId] = useState<string | null>(null)
  const [qrQueueId, setQrQueueId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [realtimeStatus, setRealtimeStatus] = useState<'connecting' | 'live' | 'offline'>('offline')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Keep untouched defaults current while the organizer is deciding what to create.
  useEffect(() => {
    const refreshDefaults = () => {
      const now = new Date()
      if (!startTimeEdited) setStartsAt(dateTimeInputValue(now))
      if (!endTimeEdited) setExpiresAt(dateTimeInputValue(new Date(now.getTime() + 24 * 60 * 60 * 1000)))
    }
    refreshDefaults()
    const timer = window.setInterval(refreshDefaults, 30_000)
    return () => window.clearInterval(timer)
  }, [startTimeEdited, endTimeEdited])

  useEffect(() => {
    const updateRoute = () => {
      setPublicQueueId(publicQueueIdFromPath(window.location.pathname))
      setIsApp(isAppPath(window.location.pathname))
    }
    window.addEventListener('popstate', updateRoute)
    return () => window.removeEventListener('popstate', updateRoute)
  }, [])

  useEffect(() => {
    if (!supabase) {
      setAuthReady(true)
      return
    }
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setAuthReady(true)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      setAuthReady(true)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const loadQueues = useCallback(async () => {
    if (!supabase || !session?.user.id) return
    setLoading(true)
    setError('')
    const [queueResult, entryResult] = await Promise.all([
      supabase.from('queues')
        .select('id, public_id, title, status, created_at, starts_at, expires_at, closed_at')
        .order('created_at', { ascending: false }),
      supabase.from('queue_entries')
        .select('id, queue_id, display_name, status, order_key, created_at')
        .order('order_key', { ascending: true }),
    ])
    if (queueResult.error || entryResult.error) {
      setError(queueResult.error?.message ?? entryResult.error?.message ?? 'Could not load your queues.')
    } else {
      setQueues((queueResult.data ?? []) as Queue[])
      setEntries((entryResult.data ?? []) as QueueEntry[])
    }
    setLoading(false)
  }, [session?.user.id])

  useEffect(() => {
    if (session) void loadQueues()
    else {
      setQueues([])
      setEntries([])
    }
  }, [session, loadQueues])

  useEffect(() => {
    if (!supabase || !session?.user.id) {
      setRealtimeStatus('offline')
      return
    }

    const client = supabase
    setRealtimeStatus(navigator.onLine ? 'connecting' : 'offline')
    const channel = client
      .channel(`organizer-queues:${session.user.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'queues',
        filter: `owner_id=eq.${session.user.id}`,
      }, () => { void loadQueues() })
    let reconnectCheck: number | undefined
    const handleOffline = () => setRealtimeStatus('offline')
    const handleOnline = () => {
      setRealtimeStatus('connecting')
      // Realtime may have missed changes while the browser had no network.
      void loadQueues()
      window.clearInterval(reconnectCheck)
      let attempts = 0
      reconnectCheck = window.setInterval(() => {
        attempts += 1
        if (channel.state === 'joined') {
          setRealtimeStatus('live')
          window.clearInterval(reconnectCheck)
        } else if (attempts >= 30) {
          setRealtimeStatus('offline')
          window.clearInterval(reconnectCheck)
        }
      }, 500)
    }
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') setRealtimeStatus('live')
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setRealtimeStatus('offline')
      })

    return () => {
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
      window.clearInterval(reconnectCheck)
      void client.removeChannel(channel)
    }
  }, [session?.user.id, loadQueues])

  // Expiration is timestamp-based, so no database event fires when a queue's
  // deadline passes. Refresh while the dashboard is visible to update its state.
  useEffect(() => {
    if (!session) return
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadQueues()
    }
    const timer = window.setInterval(refreshWhenVisible, 60_000)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [session, loadQueues])

  const openQueues = useMemo(() => queues.filter((queue) => ['open', 'scheduled'].includes(displayStatus(queue))), [queues])
  const canCreateQueue = openQueues.length < 3
  const endedQueues = useMemo(() => queues.filter((queue) => !['open', 'scheduled'].includes(displayStatus(queue))), [queues])
  const selectedQueue = queues.find((queue) => queue.id === selectedQueueId) ?? openQueues[0] ?? endedQueues[0] ?? null
  const selectedQueueEntries = selectedQueue
    ? entries.filter((entry) => entry.queue_id === selectedQueue.id && entry.status === 'waiting')
      .sort((a, b) => a.order_key - b.order_key || a.created_at.localeCompare(b.created_at))
    : []

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    setBusy(true)
    setError('')
    setNotice('')
    const result = authMode === 'sign-in'
      ? await supabase.auth.signInWithPassword({ email: email.trim(), password })
      : await supabase.auth.signUp({ email: email.trim(), password })
    if (result.error) setError(result.error.message)
    else if (authMode === 'sign-up' && !result.data.session) setNotice('Check your email for a confirmation link, then sign in.')
    else if (authMode === 'sign-up') setNotice('Your organizer account is ready.')
    setBusy(false)
  }

  async function createQueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || !session?.user.id) return
    const startTime = new Date(startsAt)
    const endTime = new Date(expiresAt)
    if (!Number.isFinite(startTime.getTime()) || !Number.isFinite(endTime.getTime())
      || startTime.getTime() < Date.now() - 60_000
      || endTime <= startTime
      || endTime.getTime() - startTime.getTime() > 24 * 60 * 60 * 1000) {
      setError('Choose a start time now or later, and an end time within 24 hours after it.')
      return
    }
    setBusy(true)
    setError('')
    const { error: createError } = await supabase.from('queues').insert({
      owner_id: session.user.id,
      title: newTitle.trim(),
      starts_at: startTime.toISOString(),
      expires_at: endTime.toISOString(),
    })
    if (createError) setError(createError.message.includes('three concurrent queues')
      ? 'You can have up to three concurrent queues. Close or wait for one to end before creating another.'
      : createError.message)
    else {
      setNewTitle('')
      setNotice(startTime.getTime() > Date.now() ? 'Queue scheduled. Share its link or QR code before it opens.' : 'Queue created.')
      await loadQueues()
    }
    setBusy(false)
  }

  async function renameQueue(queueId: string) {
    if (!supabase) return
    const title = editingTitle.trim()
    if (!title) {
      setError('Queue title cannot be empty.')
      return
    }
    setError('')
    const { error: updateError } = await supabase.from('queues').update({ title }).eq('id', queueId)
    if (updateError) setError(updateError.message)
    else {
      setEditingId(null)
      setNotice('Queue renamed.')
      await loadQueues()
    }
  }

  async function closeQueue(queueId: string) {
    if (!supabase) return
    if (!window.confirm('Close this queue? Guests will no longer be able to join.')) return
    setError('')
    const { error: updateError } = await supabase.from('queues')
      .update({ status: 'closed', closed_at: new Date().toISOString() })
      .eq('id', queueId)
    if (updateError) setError(updateError.message)
    else {
      setNotice('Queue closed. Guests can no longer join.')
      await loadQueues()
    }
  }

  async function deleteQueue(queue: Queue) {
    if (!supabase) return
    const confirmed = window.confirm(`Permanently delete "${queue.title}" and all guest entries? This cannot be undone.`)
    if (!confirmed) return
    setError('')
    const { error: deleteError } = await supabase.from('queues').delete().eq('id', queue.id)
    if (deleteError) setError(deleteError.message)
    else {
      setNotice('Queue and its guest entries deleted.')
      await loadQueues()
    }
  }

  async function advanceQueue(queueId: string) {
    if (!supabase) return
    setError('')
    const { data, error: actionError } = await supabase.rpc('organizer_advance_queue', { p_queue_id: queueId })
    if (actionError) setError(actionError.message)
    else if (!data?.ok) setNotice('There is nobody waiting in this queue.')
    else {
      setNotice(`${data.display_name} was advanced.`)
      await loadQueues()
    }
  }

  async function addManualGuest(event: FormEvent<HTMLFormElement>, queueId: string) {
    event.preventDefault()
    if (!supabase) return
    const name = manualGuestName.trim()
    if (!name) return
    setBusy(true)
    setError('')
    const { data, error: actionError } = await supabase.rpc('organizer_add_guest', {
      p_queue_id: queueId,
      p_display_name: name,
    })
    if (actionError) setError(actionError.message)
    else if (!data?.ok) setError(data?.code === 'queue_not_open' ? 'Guests can only be added while the queue is open.' : 'Could not add that guest.')
    else {
      setManualGuestName('')
      setNotice(`${name} was added to the queue.`)
      await loadQueues()
    }
    setBusy(false)
  }

  async function removeEntry(queueId: string, entryId: string) {
    if (!supabase) return
    setError('')
    const { data, error: actionError } = await supabase.rpc('organizer_remove_entry', {
      p_queue_id: queueId,
      p_entry_id: entryId,
    })
    if (actionError) setError(actionError.message)
    else if (!data?.ok) setError('That guest is no longer waiting in this queue.')
    else {
      setNotice('Guest removed from the queue.')
      await loadQueues()
    }
  }

  async function moveEntry(queueId: string, entryId: string, newPosition: number) {
    if (!supabase) return
    setError('')
    const { error: actionError } = await supabase.rpc('organizer_move_entry', {
      p_queue_id: queueId,
      p_entry_id: entryId,
      p_new_position: newPosition,
    })
    if (actionError) setError(actionError.message)
    else await loadQueues()
  }

  async function copyGuestLink(publicId: string) {
    const link = `${window.location.origin}${queuePath(publicId)}`
    try {
      await navigator.clipboard.writeText(link)
      setNotice('Guest link copied to clipboard.')
      setError('')
    } catch {
      setError(`Copy this guest link: ${link}`)
    }
  }

  function downloadQr(queue: Queue) {
    const svg = document.querySelector<SVGSVGElement>(`#qr-${queue.id} svg`)
    if (!svg) return
    const source = new XMLSerializer().serializeToString(svg)
    const svgBlob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' })
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = 576
      canvas.height = 576
      const context = canvas.getContext('2d')
      if (!context) return
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(image.src)
      const link = document.createElement('a')
      link.download = `queue-for-you-${queue.title.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'guest-link'}.png`
      link.href = canvas.toDataURL('image/png')
      link.click()
    }
    image.onerror = () => setError('Could not prepare the QR image. Please try again.')
    image.src = URL.createObjectURL(svgBlob)
  }

  if (publicQueueId) return <GuestPage publicId={publicQueueId} />
  if (!isApp) return <LandingPage />

  if (!hasSupabaseConfig) return (
    <main className="setup-page">
      <section className="setup-card">
        <span className="eyebrow">Queue for You setup</span>
        <h1>Connect your Supabase project</h1>
        <p>Copy <code>app/.env.example</code> to <code>app/.env.local</code> and fill in your project URL and publishable key.</p>
        <p className="subtle">Use the publishable key here. Keep any service-role or secret key out of the app.</p>
      </section>
    </main>
  )

  if (!authReady) return <main className="loading-page">Loading your session…</main>

  if (!session) return (
    <main className="auth-page">
      <section className="auth-card">
        <a className="wordmark" href={homePath}>Queue for You<span>.</span></a>
        <span className="eyebrow">A calmer way to wait</span>
        <h1>{authMode === 'sign-in' ? 'Welcome back' : 'Create your organizer account'}</h1>
        <p className="auth-intro">Set up a queue in minutes. Guests can join from a link, with no account needed.</p>
        <form className="auth-form" onSubmit={handleAuth}>
          <label htmlFor="email">Email address</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          <label htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete={authMode === 'sign-in' ? 'current-password' : 'new-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} />
          {error && <p className="message error-message" role="alert">{error}</p>}
          {notice && <p className="message success-message" role="status">{notice}</p>}
          <button className="primary-button full-width" type="submit" disabled={busy}>{busy ? 'Please wait…' : authMode === 'sign-in' ? 'Sign in' : 'Create account'}</button>
        </form>
        <p className="auth-switch">
          {authMode === 'sign-in' ? 'New to Queue for You?' : 'Already have an account?'}{' '}
          <button type="button" className="text-button" onClick={() => { setAuthMode(authMode === 'sign-in' ? 'sign-up' : 'sign-in'); setError(''); setNotice('') }}>
            {authMode === 'sign-in' ? 'Create an account' : 'Sign in'}
          </button>
        </p>
        <p className="privacy-note">Guest names are visible to the organizer. Guest contact details aren’t collected in this version.</p>
      </section>
    </main>
  )

  return (
    <main className="dashboard-page">
      <header className="topbar">
        <a className="wordmark" href={homePath}>Queue for You<span>.</span></a>
        <div className="account-menu"><span className="account-email">{session.user.email}</span><button className="quiet-button" type="button" onClick={() => void supabase?.auth.signOut()}>Sign out</button></div>
      </header>
      <section className="dashboard-content">
        <div className="dashboard-heading">
          <div><span className="eyebrow">Organizer dashboard</span><h1>Your queues</h1><p>Create a queue, share the link, and spend less time managing the line.</p></div>
          <span className="queue-count">{openQueues.filter((queue) => displayStatus(queue) === 'open').length} open · {openQueues.filter((queue) => displayStatus(queue) === 'scheduled').length} scheduled</span>
        </div>
        <form className="create-card" onSubmit={createQueue}>
          <div className="create-copy"><span className="step-dot">+</span><div><h2>Plan a queue</h2><p>Choose when it opens and closes. Share the link ahead of time.</p></div></div>
          <div className="create-fields">
            <label className="visually-hidden" htmlFor="queue-title">Queue name</label>
            <input className="create-title-input" id="queue-title" maxLength={100} required placeholder="e.g. Wedding reception line" value={newTitle} onChange={(event) => setNewTitle(event.target.value)} />
            <label className="schedule-field">Starts<input id="queue-start" type="datetime-local" required min={dateTimeInputValue(new Date())} value={startsAt} onChange={(event) => { setStartTimeEdited(true); setStartsAt(event.target.value) }} /></label>
            <label className="schedule-field">Ends<input id="queue-end" type="datetime-local" required min={startsAt} max={dateTimeInputValue(new Date(new Date(startsAt).getTime() + 24 * 60 * 60 * 1000))} value={expiresAt} onChange={(event) => { setEndTimeEdited(true); setExpiresAt(event.target.value) }} /></label>
            <button type="submit" className="primary-button" disabled={busy || !newTitle.trim() || !canCreateQueue}>{busy ? 'Creating…' : 'Create queue'}</button>
          </div>
          {!canCreateQueue && <p className="queue-limit-note">You have three concurrent queues. Close one before creating another.</p>}
        </form>
        {error && <p className="message error-message page-message" role="alert">{error}</p>}
        {notice && <p className="message success-message page-message" role="status">{notice}</p>}

        <section className="queue-section">
          <div className="section-heading"><h2>Queues</h2><div className="refresh-actions"><span className={`live-indicator ${realtimeStatus}`}><span />{realtimeStatus === 'live' ? 'Live updates on' : realtimeStatus === 'connecting' ? 'Connecting…' : 'Manual refresh'}</span><button type="button" className="text-button" onClick={() => void loadQueues()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button></div></div>
          {loading && queues.length === 0 ? <p className="empty-state">Loading queues…</p> : queues.length === 0 ? (
            <div className="empty-state"><span className="empty-mark">+</span><p>No queues yet. Create one above to get started.</p></div>
          ) : <div className="organizer-workspace">
            <aside className="queue-sidebar" aria-label="Your queues">
              {openQueues.length > 0 && <div className="queue-list-group"><h3>Open and scheduled</h3>{openQueues.map((queue) => {
                const waiting = entries.filter((entry) => entry.queue_id === queue.id && entry.status === 'waiting').length
                return <button key={queue.id} type="button" className={`queue-select ${selectedQueue?.id === queue.id ? 'selected' : ''}`} onClick={() => setSelectedQueueId(queue.id)} aria-pressed={selectedQueue?.id === queue.id}>
                  <span className="queue-select-title">{queue.title}</span><span className="queue-select-meta">{waiting} waiting</span>
                </button>
              })}</div>}
              {endedQueues.length > 0 && <div className="queue-list-group"><h3>Closed and expired</h3>{endedQueues.map((queue) => {
                const total = entries.filter((entry) => entry.queue_id === queue.id).length
                return <button key={queue.id} type="button" className={`queue-select ended-select ${selectedQueue?.id === queue.id ? 'selected' : ''}`} onClick={() => setSelectedQueueId(queue.id)} aria-pressed={selectedQueue?.id === queue.id}>
                  <span className="queue-select-title">{queue.title}</span><span className="queue-select-meta">{displayStatus(queue)} · {total} guests</span>
                </button>
              })}</div>}
            </aside>
            {selectedQueue && <article className="queue-detail">
              <div className="queue-detail-header"><div><span className={`status-pill ${displayStatus(selectedQueue) === 'open' ? 'open-pill' : 'ended-pill'}`}><span />{displayStatus(selectedQueue)}</span>
                {editingId === selectedQueue.id ? <div className="rename-form"><label className="visually-hidden" htmlFor={`rename-${selectedQueue.id}`}>Queue title</label><input id={`rename-${selectedQueue.id}`} maxLength={100} autoFocus value={editingTitle} onChange={(event) => setEditingTitle(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void renameQueue(selectedQueue.id) } if (event.key === 'Escape') setEditingId(null) }} /><button type="button" className="small-button" onClick={() => void renameQueue(selectedQueue.id)}>Save</button><button type="button" className="small-button secondary-small" onClick={() => setEditingId(null)}>Cancel</button></div> : <h2>{selectedQueue.title}</h2>}
                <p className="queue-meta">Created {formatDate(selectedQueue.created_at)} · {displayStatus(selectedQueue) === 'open' ? `Expires ${formatDate(selectedQueue.expires_at)}` : `Ended ${formatDate(selectedQueue.closed_at ?? selectedQueue.expires_at)}`}</p>
              </div><span className="detail-waiting-count"><strong>{selectedQueueEntries.length}</strong><span>waiting</span></span></div>
              <div className="share-row"><a className="text-button" href={queuePath(selectedQueue.public_id)}>Open guest page</a><button type="button" className="text-button" onClick={() => void copyGuestLink(selectedQueue.public_id)}>Copy guest link</button><button type="button" className="text-button" onClick={() => setQrQueueId(qrQueueId === selectedQueue.id ? null : selectedQueue.id)}>{qrQueueId === selectedQueue.id ? 'Hide QR' : 'Show QR'}</button></div>
              {qrQueueId === selectedQueue.id && <div className="qr-panel" id={`qr-${selectedQueue.id}`}><QRCodeSVG value={`${window.location.origin}${queuePath(selectedQueue.public_id)}`} size={144} level="M" title={`Guest link for ${selectedQueue.title}`} /><span>Scan to join this queue</span><button type="button" className="text-button" onClick={() => downloadQr(selectedQueue)}>Download PNG</button></div>}
              <div className="detail-line"><div className="line-panel-heading"><h3>Waiting guests</h3><button type="button" className="primary-button" disabled={selectedQueueEntries.length === 0 || displayStatus(selectedQueue) !== 'open'} onClick={() => void advanceQueue(selectedQueue.id)}>Advance next</button></div>
                {displayStatus(selectedQueue) === 'open' && <form className="manual-guest-form" onSubmit={(event) => void addManualGuest(event, selectedQueue.id)}><label className="visually-hidden" htmlFor="manual-guest-name">Guest name</label><input id="manual-guest-name" maxLength={80} required placeholder="Add someone without a phone" value={manualGuestName} onChange={(event) => setManualGuestName(event.target.value)} /><button type="submit" className="small-button" disabled={busy || !manualGuestName.trim()}>Add guest</button></form>}
                {selectedQueueEntries.length === 0 ? <p className="line-empty">No guests are waiting in this queue.</p> : <ol className="guest-list">{selectedQueueEntries.map((entry, index) => <li key={entry.id}>
                  <span className="guest-position">{index + 1}</span><span className="guest-name">{entry.display_name}</span>
                  {displayStatus(selectedQueue) === 'open' && <span className="guest-controls"><button type="button" aria-label={`Move ${entry.display_name} up`} title="Move up" disabled={index === 0} onClick={() => void moveEntry(selectedQueue.id, entry.id, index)}>&uarr;</button><button type="button" aria-label={`Move ${entry.display_name} down`} title="Move down" disabled={index === selectedQueueEntries.length - 1} onClick={() => void moveEntry(selectedQueue.id, entry.id, index + 2)}>&darr;</button><button type="button" aria-label={`Remove ${entry.display_name}`} title="Remove guest" onClick={() => void removeEntry(selectedQueue.id, entry.id)}>&times;</button></span>}
                </li>)}</ol>}
              </div>
              <div className="queue-detail-actions">{['open', 'scheduled'].includes(displayStatus(selectedQueue)) ? <><button type="button" className="text-button" onClick={() => { setEditingId(selectedQueue.id); setEditingTitle(selectedQueue.title) }}>Rename queue</button><button type="button" className="text-button danger-text" onClick={() => void closeQueue(selectedQueue.id)}>Close queue</button></> : <button type="button" className="text-button danger-text" onClick={() => void deleteQueue(selectedQueue)}>Delete queue</button>}</div>
            </article>}
          </div>}
        </section>
      </section>
    </main>
  )
}

export default App

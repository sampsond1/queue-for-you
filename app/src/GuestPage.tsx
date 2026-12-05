import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { supabase } from './lib/supabase'
import { homePath } from './lib/paths'
import './GuestPage.css'

type PublicQueue = { title: string; status: 'open' | 'scheduled' | 'closed' | 'expired'; starts_at: string; expires_at: string }
type GuestEntry = {
  entry_id: string
  display_name: string
  status: 'waiting' | 'completed' | 'cancelled' | 'removed'
  position: number | null
  queue_title: string
  queue_status: 'open' | 'scheduled' | 'closed' | 'expired'
  starts_at: string
  expires_at: string
}
type RpcResult<T> = T & { ok: boolean; code?: string }

function tokenStorageKey(publicId: string) {
  return `simple-queue:guest-token:${publicId}`
}

function createGuestToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function formatExpiry(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

export default function GuestPage({ publicId }: { publicId: string }) {
  const [queue, setQueue] = useState<PublicQueue | null>(null)
  const [entry, setEntry] = useState<GuestEntry | null>(null)
  const [token, setToken] = useState('')
  const [pendingRejoinToken, setPendingRejoinToken] = useState('')
  const [name, setName] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refreshEntry = useCallback(async (guestToken: string) => {
    if (!supabase) return
    const { data, error: rpcError } = await supabase.rpc('get_guest_entry', {
      p_public_id: publicId,
      p_guest_token: guestToken,
    })
    if (rpcError) {
      setError(rpcError.message)
      return
    }
    const result = data as RpcResult<GuestEntry>
    if (!result.ok) {
      setEntry(null)
      return
    }
    setEntry(result)
    setName(result.display_name)
  }, [publicId])

  const refreshQueue = useCallback(async () => {
    if (!supabase) return
    const { data, error: rpcError } = await supabase.rpc('get_public_queue', { p_public_id: publicId })
    if (rpcError) {
      setError(rpcError.message)
      return
    }
    const result = data as RpcResult<PublicQueue>
    if (result.ok) setQueue(result)
    else setError('We couldn’t find that queue. Check the link and try again.')
  }, [publicId])

  useEffect(() => {
    let active = true
    async function load() {
      if (!supabase) {
        setError('Supabase is not configured for this app.')
        setLoading(false)
        return
      }
      const storedToken = window.localStorage.getItem(tokenStorageKey(publicId)) ?? ''
      if (active) setToken(storedToken)
      const { data, error: rpcError } = await supabase.rpc('get_public_queue', { p_public_id: publicId })
      if (!active) return
      if (rpcError) {
        setError(rpcError.message)
      } else {
        const result = data as RpcResult<PublicQueue>
        if (result.ok) setQueue(result)
        else setError('We couldn’t find that queue. Check the link and try again.')
      }
      if (storedToken) await refreshEntry(storedToken)
      if (active) setLoading(false)
    }
    void load()
    return () => { active = false }
  }, [publicId, refreshEntry])

  useEffect(() => {
    if (!token || entry?.status !== 'waiting') return
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshQueue()
        void refreshEntry(token)
      }
    }
    const intervalId = window.setInterval(refreshWhenVisible, 15_000)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [entry?.status, refreshEntry, refreshQueue, token])

  useEffect(() => {
    if (queue?.status !== 'scheduled') return
    const delay = Math.max(0, Date.parse(queue.starts_at) - Date.now())
    const timer = window.setTimeout(() => { void refreshQueue() }, delay + 250)
    return () => window.clearTimeout(timer)
  }, [queue?.starts_at, queue?.status, refreshQueue])

  async function joinQueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || !queue || !name.trim()) return
    setBusy(true)
    setError('')
    setNotice('')

    // Save the token before the request so a retry after a network interruption
    // can safely reuse the same token and the database can make the join idempotent.
    const guestToken = token || createGuestToken()
    window.localStorage.setItem(tokenStorageKey(publicId), guestToken)
    setToken(guestToken)

    const { data, error: rpcError } = await supabase.rpc('join_queue', {
      p_public_id: publicId,
      p_display_name: name.trim(),
      p_guest_token: guestToken,
    })
    if (rpcError) setError(rpcError.code === 'P0001'
      ? 'This queue is full. Please try again later.'
      : rpcError.message)
    else {
      const result = data as RpcResult<GuestEntry>
      if (!result.ok) setError(result.code === 'queue_not_started' ? 'This queue has not opened yet.' : 'This queue is closed or has expired.')
      else {
        setEntry({ ...result, queue_title: queue.title, queue_status: queue.status, starts_at: queue.starts_at, expires_at: queue.expires_at })
        setNotice('You’re in the queue. Keep this page or return from the same browser to check your spot.')
      }
    }
    setBusy(false)
  }

  async function cancelEntry() {
    if (!supabase || !token || !window.confirm('Leave this queue?')) return
    setBusy(true)
    setError('')
    const { data, error: rpcError } = await supabase.rpc('cancel_guest_entry', {
      p_public_id: publicId,
      p_guest_token: token,
    })
    if (rpcError) setError(rpcError.message)
    else {
      const result = data as RpcResult<{ status: GuestEntry['status'] }>
      if (!result.ok) setError('We couldn’t find your place in this queue.')
      else {
        setEntry((current) => current ? { ...current, status: result.status, position: null } : current)
        setNotice('You’ve left the queue.')
      }
    }
    setBusy(false)
  }

  async function rejoinQueue() {
    if (!supabase || !queue || !entry || queue.status !== 'open') return
    setBusy(true)
    setError('')
    setNotice('')

    // A fresh token creates a new entry. Keep it through failed requests so a
    // retry remains idempotent if the server accepted the join but the response was lost.
    const guestToken = pendingRejoinToken || createGuestToken()
    setPendingRejoinToken(guestToken)
    window.localStorage.setItem(tokenStorageKey(publicId), guestToken)
    setToken(guestToken)

    const { data, error: rpcError } = await supabase.rpc('join_queue', {
      p_public_id: publicId,
      p_display_name: entry.display_name,
      p_guest_token: guestToken,
    })
    if (rpcError) setError(rpcError.code === 'P0001'
      ? 'This queue is full. Please try again later.'
      : rpcError.message)
    else {
      const result = data as RpcResult<GuestEntry>
      if (!result.ok) setError(result.code === 'queue_not_started' ? 'This queue has not opened yet.' : 'This queue is closed or has expired.')
      else {
        setEntry({ ...result, queue_title: queue.title, queue_status: queue.status, starts_at: queue.starts_at, expires_at: queue.expires_at })
        setPendingRejoinToken('')
        setNotice('You’re back in line at the end of the queue.')
      }
    }
    setBusy(false)
  }

  return (
    <main className="guest-page">
      <header className="guest-header"><a className="wordmark" href={homePath}>Queue for You<span>.</span></a></header>
      <section className="guest-card">
        <span className="eyebrow">Guest queue</span>
        {loading ? <p className="guest-loading">Opening your queue…</p> : error && !queue ? <>
          <h1>Queue unavailable</h1><p className="guest-copy">{error}</p>
        </> : queue && <>
          <h1>{queue.title}</h1>
          {queue.status === 'scheduled' && <div className="guest-status-ended">This queue opens {formatExpiry(queue.starts_at)}. You can join when it opens.</div>}
          {(queue.status === 'closed' || queue.status === 'expired') && <div className="guest-status-ended">This queue is {queue.status}. New guests can’t join.</div>}
          {entry ? <>
            <p className="guest-copy">Your place is saved in this browser. We refresh your position about every 15 seconds while this page is open. Keep this browser data to retain access; your spot can’t be recovered on another device or after clearing site data.</p>
            <div className="position-panel">
              {entry.status === 'waiting' ? <><span className="position-label">Your current position</span><strong>{entry.position ?? '—'}</strong><span className="position-caption">in line</span></> : <><span className="position-label">Your queue status</span><strong className="entry-status">{entry.status}</strong></>}
            </div>
            <div className="guest-entry-name">Joining as <strong>{entry.display_name}</strong></div>
            <button type="button" className="guest-refresh" disabled={busy} onClick={() => void refreshEntry(token)}>Refresh my position</button>
            {entry.status === 'waiting' && <button type="button" className="guest-cancel" disabled={busy} onClick={() => void cancelEntry()}>Leave the queue</button>}
            {(entry.status === 'completed' || entry.status === 'cancelled') && queue.status === 'open' && <button type="button" className="primary-button full-width" disabled={busy} onClick={() => void rejoinQueue()}>{busy ? 'Rejoining…' : 'Join the line again'}</button>}
            {(entry.status === 'completed' || entry.status === 'cancelled') && queue.status !== 'open' && <p className="guest-copy">{queue.status === 'scheduled' ? `This queue opens ${formatExpiry(queue.starts_at)}; you can rejoin after it opens.` : 'This queue is no longer open, so you can’t rejoin.'}</p>}
          </> : queue.status === 'open' ? <>
            <p className="guest-copy">Join the line with your name. No account or download needed. Your spot is linked to this browser, so keep its site data to check or leave the queue later.</p>
            <form className="guest-join-form" onSubmit={joinQueue}>
              <label htmlFor="guest-name">Your name</label>
              <input id="guest-name" maxLength={80} autoComplete="name" required value={name} onChange={(event) => setName(event.target.value)} placeholder="Enter your name" />
              <button type="submit" className="primary-button" disabled={busy || !name.trim()}>{busy ? 'Joining…' : 'Join the queue'}</button>
            </form>
            <p className="guest-expiry">This queue closes {formatExpiry(queue.expires_at)}.</p>
          </> : queue.status === 'scheduled' ? <><p className="guest-copy">This queue hasn’t opened yet. You can join starting {formatExpiry(queue.starts_at)}.</p><p className="guest-expiry">It closes {formatExpiry(queue.expires_at)}.</p><button type="button" className="guest-refresh" onClick={() => void refreshQueue()}>Refresh queue status</button></> : null}
        </>}
        {error && queue && <p className="message error-message" role="alert">{error}</p>}
        {notice && <p className="message success-message" role="status">{notice}</p>}
      </section>
      <p className="guest-footer">Queue for You · A simpler way to wait</p>
    </main>
  )
}

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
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
  email_notifications: boolean
  notification_email: string | null
}
type RpcResult<T> = T & { ok: boolean; code?: string }

function tokenStorageKey(publicId: string) {
  return `simple-queue:guest-token:${publicId}`
}

const lastQueuePathKey = 'simple-queue:last-guest-queue-path'

function createGuestToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function formatExpiry(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function decodeBase64Url(value: string) {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

export default function GuestPage({ publicId }: { publicId: string }) {
  const [queue, setQueue] = useState<PublicQueue | null>(null)
  const [entry, setEntry] = useState<GuestEntry | null>(null)
  const [token, setToken] = useState('')
  const [pendingRejoinToken, setPendingRejoinToken] = useState('')
  const [name, setName] = useState('')
  const [emailNotifications, setEmailNotifications] = useState(false)
  const [notificationEmail, setNotificationEmail] = useState('')
  const [pushEnabled, setPushEnabled] = useState(false)
  const [pushSupported, setPushSupported] = useState(false)
  const [pushUnavailableReason, setPushUnavailableReason] = useState('')
  const [showIosInstallHelp, setShowIosInstallHelp] = useState(false)
  const preferenceEntryId = useRef<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    window.localStorage.setItem(lastQueuePathKey, window.location.pathname)
  }, [publicId])

  async function prepareHomeScreenHandoff(guestToken: string) {
    if (!supabase) return
    const { data, error: handoffError } = await supabase.rpc('create_guest_handoff', {
      p_public_id: publicId,
      p_guest_token: guestToken,
    })
    const result = data as RpcResult<{ code: string }> | null
    if (handoffError || !result?.ok || !result.code) {
      setNotice('Could not prepare Home Screen access. Refresh the page and try again.')
      return
    }
    const target = new URL(window.location.href)
    target.searchParams.set('handoff', result.code)
    window.location.assign(target.href)
  }

  useEffect(() => {
    const isAppleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    const isHomeScreenApp = window.matchMedia('(display-mode: standalone)').matches
      || ('standalone' in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
    const apisAvailable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext
    if (isAppleMobile && !isHomeScreenApp) {
      setPushSupported(false)
      setPushUnavailableReason('On iPhone or iPad, tap Share, choose “Add to Home Screen,” then open Queue for You from its new Home Screen icon. You can enable notifications here after opening it that way.')
    } else if (!apisAvailable) {
      setPushSupported(false)
      setPushUnavailableReason('This browser or connection does not support browser notifications. Try a supported browser over HTTPS.')
    } else {
      setPushSupported(true)
      setPushUnavailableReason('')
    }
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then(async (registration) => {
        const subscription = await registration?.pushManager.getSubscription()
        setPushEnabled(Boolean(subscription))
      })
    }
  }, [])

  async function togglePushNotifications() {
    if (pushEnabled) {
      const registration = await navigator.serviceWorker.getRegistration()
      const subscription = await registration?.pushManager.getSubscription()
      if (subscription) {
        if (supabase && token) await supabase.rpc('remove_guest_push_subscription', { p_public_id: publicId, p_guest_token: token })
        await subscription.unsubscribe()
      }
      setPushEnabled(false)
      setNotice('Browser notifications turned off for this device.')
      return
    }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    const prompt = ios
      ? 'To get notifications on iPhone or iPad, first use Share → Add to Home Screen and open Queue for You from its Home Screen icon. Then allow notifications in the browser prompt. Continue?'
      : 'Your browser will ask whether Queue for You can send notifications. Choose Allow to get a notification when you reach the front. Continue?'
    if (!window.confirm(prompt)) return
    if (Notification.permission === 'denied') {
      setNotice('Notifications are blocked in browser settings. Allow them for this site, then try again.')
      return
    }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
    if (permission !== 'granted') {
      setNotice('Browser notifications were not enabled.')
      return
    }
    try {
      const publicKey = import.meta.env.VITE_WEB_PUSH_PUBLIC_KEY
      if (!publicKey) throw new Error('Browser notifications are not configured yet.')
      const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      const existing = await registration.pushManager.getSubscription()
      const subscription = existing ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeBase64Url(publicKey) })
      if (!supabase || !token) throw new Error('Your queue spot could not be verified. Refresh and try again.')
      const { data, error: saveError } = await supabase.rpc('save_guest_push_subscription', {
        p_public_id: publicId,
        p_guest_token: token,
        p_subscription: subscription.toJSON(),
      })
      if (saveError || !(data as { ok?: boolean } | null)?.ok) {
        await subscription.unsubscribe()
        throw new Error(saveError?.message ?? 'Your queue spot could not be verified. Refresh and try again.')
      }
      setPushEnabled(true)
      setNotice('Browser notifications are enabled on this device.')
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Could not enable browser notifications.')
    }
  }

  async function attachExistingPushSubscription(guestToken: string) {
    if (!supabase || !('serviceWorker' in navigator)) return false
    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager.getSubscription()
    if (!subscription) return false
    const { data, error: saveError } = await supabase.rpc('save_guest_push_subscription', {
      p_public_id: publicId,
      p_guest_token: guestToken,
      p_subscription: subscription.toJSON(),
    })
    if (saveError || !(data as { ok?: boolean } | null)?.ok) {
      console.error('Could not attach the existing browser push subscription to the queue entry.', saveError)
      return false
    }
    setPushEnabled(true)
    return true
  }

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
    if (preferenceEntryId.current !== result.entry_id) {
      preferenceEntryId.current = result.entry_id
      setEmailNotifications(result.email_notifications ?? false)
      setNotificationEmail(result.notification_email ?? '')
    }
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
      let storedToken = window.localStorage.getItem(tokenStorageKey(publicId)) ?? ''
      const handoffCode = new URLSearchParams(window.location.search).get('handoff')
      if (handoffCode && !storedToken) {
        const newGuestToken = createGuestToken()
        const { data: handoffData, error: handoffError } = await supabase.rpc('consume_guest_handoff', {
          p_code: handoffCode,
          p_new_guest_token: newGuestToken,
        })
        const handoffResult = handoffData as RpcResult<Record<string, never>> | null
        if (!handoffError && handoffResult?.ok) {
          storedToken = newGuestToken
          window.localStorage.setItem(tokenStorageKey(publicId), storedToken)
        } else {
          setNotice('This Home Screen access link expired. Open the queue in Safari and prepare it again.')
        }
        window.history.replaceState(null, '', window.location.pathname)
      }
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
      if (storedToken) {
        await refreshEntry(storedToken)
      }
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
        const pushAttached = await attachExistingPushSubscription(guestToken)
        setEntry({ ...result, email_notifications: false, notification_email: null, queue_title: queue.title, queue_status: queue.status, starts_at: queue.starts_at, expires_at: queue.expires_at })
        preferenceEntryId.current = result.entry_id
        setNotice(pushAttached
          ? 'You’re in the queue. Browser notifications are enabled for this spot.'
          : 'You’re in the queue. Keep this page or return from the same browser to check your spot.')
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

  async function saveNotificationPreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || !token || !entry || entry.status !== 'waiting') return
    setBusy(true)
    setError('')
    const { data, error: rpcError } = await supabase.rpc('update_guest_notification_preferences', {
      p_public_id: publicId,
      p_guest_token: token,
      p_email_notifications: emailNotifications,
      p_notification_email: emailNotifications ? notificationEmail.trim() : null,
    })
    if (rpcError) setError(rpcError.message)
    else {
      const result = data as RpcResult<{ email_notifications: boolean; notification_email: string | null }>
      if (!result.ok) setError('Your place in the queue could not be found. Refresh the page and try again.')
      else {
        setEntry((current) => current ? { ...current, ...result } : current)
        preferenceEntryId.current = entry.entry_id
        setNotice(result.email_notifications ? 'Email notification preference saved.' : 'Email notifications turned off.')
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
        const pushAttached = await attachExistingPushSubscription(guestToken)
        setEntry({ ...result, email_notifications: false, notification_email: null, queue_title: queue.title, queue_status: queue.status, starts_at: queue.starts_at, expires_at: queue.expires_at })
        preferenceEntryId.current = result.entry_id
        setPendingRejoinToken('')
        setNotice(pushAttached
          ? 'You’re back in line at the end of the queue. Browser notifications are enabled for this spot.'
          : 'You’re back in line at the end of the queue.')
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
            {entry.status === 'waiting' && <form className="notification-preferences" onSubmit={saveNotificationPreferences}>
              <div className="notification-heading"><strong>Queue notifications</strong><span>Choose how we can reach you when you reach the front.</span></div>
              <label className="notification-option unavailable" aria-disabled="true" onClick={(event) => { event.preventDefault(); setNotice('Email notifications would cost me money to provide. If you’re interested in this feature, please consider donating or contact me to let me know.') }}>
                <input type="checkbox" disabled />
                <span><strong>Email</strong><small>Currently unavailable</small></span>
              </label>
              {emailNotifications && <label className="notification-email-label" htmlFor="notification-email">Email address
                <input id="notification-email" type="email" autoComplete="email" required maxLength={254} value={notificationEmail} onChange={(event) => setNotificationEmail(event.target.value)} placeholder="you@example.com" />
              </label>}
              <label className={`notification-option${pushSupported ? '' : ' unavailable'}`} onClick={(event) => {
                if (!pushSupported && pushUnavailableReason.startsWith('On iPhone or iPad')) {
                  event.preventDefault()
                  setShowIosInstallHelp(true)
                }
              }}>
                <input type="checkbox" checked={pushEnabled} disabled={!pushSupported || busy} onChange={() => void togglePushNotifications()} />
                <span><strong>Browser notifications</strong><small>{pushSupported ? (pushEnabled ? 'Enabled on this device' : 'Get notified when you reach the front') : pushUnavailableReason}</small></span>
              </label>
              {showIosInstallHelp && <div className="notification-ios-help" role="status">
                <div className="notification-ios-share-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12v7h14v-7" /></svg></div>
                <div><strong>Add Queue for You to your Home Screen</strong><p>Prepare a one-time access link first so your queue spot can transfer from Safari into the Home Screen app.</p><button type="button" className="notification-handoff-button" disabled={busy} onClick={() => void prepareHomeScreenHandoff(token)}>Prepare Home Screen app</button><ol>
                  <li>Tap the Share icon shown above in Safari.</li>
                  <li>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
                  <li>Open Queue for You from the new Home Screen icon and enable notifications here.</li>
                </ol></div>
              </div>}
              <label className="notification-option unavailable" aria-disabled="true">
                <input type="checkbox" disabled />
                <span><strong>Text message</strong><small>Coming later</small></span>
              </label>
              <button type="submit" className="notification-save" disabled={busy || (emailNotifications && !notificationEmail.trim())}>{busy ? 'Saving…' : 'Save preferences'}</button>
            </form>}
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

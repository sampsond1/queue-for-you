import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const headers = { 'Content-Type': 'application/json' }

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  const webhookSecret = Deno.env.get('QUEUE_PUSH_WEBHOOK_SECRET')
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT')
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!webhookSecret || !publicKey || !privateKey || !subject || !url || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Push delivery is not configured.' }), { status: 503, headers })
  }
  if (request.headers.get('x-webhook-secret') !== webhookSecret) return new Response('Unauthorized', { status: 401 })
  try {
    const payload = await request.json()
    const id = payload?.record?.id
    if (typeof id !== 'string') return new Response(JSON.stringify({ error: 'Missing outbox record.' }), { status: 400, headers })
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
    const { data: event, error } = await admin.from('queue_push_outbox').select('id,entry_id,queue_title,sent_at').eq('id', id).maybeSingle()
    if (error) throw error
    if (!event || event.sent_at) return new Response(JSON.stringify({ ok: true, skipped: true }), { headers })
    const { data: subscription, error: subscriptionError } = await admin.from('queue_push_subscriptions')
      .select('endpoint,p256dh,auth').eq('entry_id', event.entry_id).maybeSingle()
    if (subscriptionError) throw subscriptionError
    if (!subscription) {
      await admin.from('queue_push_outbox').update({ sent_at: new Date().toISOString() }).eq('id', id)
      return new Response(JSON.stringify({ ok: true, skipped: true }), { headers })
    }
    webpush.setVapidDetails(subject, publicKey, privateKey)
    try {
      await webpush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, JSON.stringify({
        title: event.queue_title,
        body: 'You have reached the front of the queue.',
        url: Deno.env.get('APP_BASE_URL') ?? 'https://sampsond1.github.io/queue-for-you/',
      }))
    } catch (sendError) {
      const status = (sendError as { statusCode?: number }).statusCode
      if (status === 404 || status === 410) await admin.from('queue_push_subscriptions').delete().eq('entry_id', event.entry_id)
      await admin.from('queue_push_outbox').update({ last_error: `Push service returned HTTP ${status ?? 'unknown'}` }).eq('id', id)
      if (status !== 404 && status !== 410) throw sendError
    }
    const { error: updateError } = await admin.from('queue_push_outbox').update({ sent_at: new Date().toISOString(), last_error: null }).eq('id', id)
    if (updateError) throw updateError
    return new Response(JSON.stringify({ ok: true }), { headers })
  } catch (error) {
    console.error('Push delivery failed', error)
    return new Response(JSON.stringify({ error: 'Could not deliver push notification.' }), { status: 500, headers })
  }
})

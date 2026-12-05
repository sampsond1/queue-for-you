import { createClient } from 'npm:@supabase/supabase-js@2'

const responseHeaders = { 'Content-Type': 'application/json' }

function encodeBase64(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function encodeMimeBody(value: string) {
  const encoded = encodeBase64(new TextEncoder().encode(value))
  return encoded.match(/.{1,76}/g)?.join('\r\n') ?? ''
}

function encodeBase64Url(bytes: Uint8Array) {
  return encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function encodeMimeSubject(value: string) {
  const chunks: string[] = []
  let chunk = ''
  for (const character of value) {
    const candidate = chunk + character
    if (chunk && encodeBase64(new TextEncoder().encode(candidate)).length > 60) {
      chunks.push(chunk)
      chunk = character
    } else {
      chunk = candidate
    }
  }
  if (chunk) chunks.push(chunk)
  return chunks.map((part) => `=?UTF-8?B?${encodeBase64(new TextEncoder().encode(part))}?=`).join('\r\n ')
}

async function getGoogleAccessToken(clientId: string, clientSecret: string, refreshToken: string) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  })
  const result = await response.json()
  if (!response.ok || typeof result.access_token !== 'string') {
    throw new Error(`Google token refresh failed (HTTP ${response.status}).`)
  }
  return result.access_token as string
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok')
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const webhookSecret = Deno.env.get('QUEUE_NOTIFICATION_WEBHOOK_SECRET')
  const googleClientId = Deno.env.get('GMAIL_CLIENT_ID')
  const googleClientSecret = Deno.env.get('GMAIL_CLIENT_SECRET')
  const googleRefreshToken = Deno.env.get('GMAIL_REFRESH_TOKEN')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!webhookSecret || !googleClientId || !googleClientSecret || !googleRefreshToken || !supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ error: 'Gmail delivery is not configured.' }), { status: 503, headers: responseHeaders })
  }
  if (request.headers.get('x-webhook-secret') !== webhookSecret) {
    return new Response('Unauthorized', { status: 401 })
  }

  try {
    const payload = await request.json()
    const notificationId = payload?.record?.id
    if (typeof notificationId !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing notification record.' }), { status: 400, headers: responseHeaders })
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
    const { data: notification, error: readError } = await admin
      .from('queue_notification_outbox')
      .select('id, recipient_email, guest_name, queue_title, sent_at')
      .eq('id', notificationId)
      .maybeSingle()
    if (readError) throw readError
    if (!notification || notification.sent_at) {
      return new Response(JSON.stringify({ ok: true, skipped: true }), { headers: responseHeaders })
    }

    const accessToken = await getGoogleAccessToken(googleClientId, googleClientSecret, googleRefreshToken)
    const queueTitle = notification.queue_title.replace(/[\r\n]+/g, ' ').replace(/[<>]/g, '')
    const guestName = notification.guest_name.replace(/[\r\n]+/g, ' ').replace(/[<>]/g, '')
    const subject = encodeMimeSubject(`You're at the front of ${queueTitle}`)
    const body = `Hi ${guestName},\n\nYou're at the front of the line for ${queueTitle}. Please check in with the organizer now.`
    const mimeMessage = [
      `To: ${notification.recipient_email}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      encodeMimeBody(body),
    ].join('\r\n')

    const sendResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: encodeBase64Url(new TextEncoder().encode(mimeMessage)) }),
    })
    if (!sendResponse.ok) {
      const details = (await sendResponse.text()).slice(0, 900)
      await admin.from('queue_notification_outbox')
        .update({ last_error: `Gmail API returned HTTP ${sendResponse.status}: ${details}` })
        .eq('id', notificationId)
      return new Response(JSON.stringify({ error: 'Gmail rejected the message.' }), { status: 502, headers: responseHeaders })
    }

    const { error: updateError } = await admin.from('queue_notification_outbox')
      .update({ sent_at: new Date().toISOString(), last_error: null })
      .eq('id', notificationId)
    if (updateError) throw updateError
    return new Response(JSON.stringify({ ok: true }), { headers: responseHeaders })
  } catch (error) {
    console.error('Queue notification delivery failed', error)
    return new Response(JSON.stringify({ error: 'Could not deliver queue notification.' }), { status: 500, headers: responseHeaders })
  }
})

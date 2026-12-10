# Queue for You

A React, TypeScript, and Vite app backed by Supabase. Organizers create and manage queues; guests join through a public link without creating an account.

## Local setup

1. Create a Supabase project and apply the SQL files in `../supabase/migrations/` in filename order. The SQL files are reviewable migrations; applying them to a hosted project is a separate, deliberate step.
2. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the Supabase project.
3. From this directory, run `npm install` and `npm run dev`.

Use only the Supabase publishable key in the browser. Never put a service-role key in a `VITE_` variable or client code.

## Cloudflare Workers deployment

Connect this GitHub repository to the existing `queue-for-you` Worker with
Workers Builds. Configure:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Root directory | `app` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |

Add these build environment variables in Workers Builds: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_WEB_PUSH_PUBLIC_KEY`. The Supabase publishable key is intended for browser use; never expose a service-role key or other backend secret in a `VITE_` variable.

`wrangler.jsonc` configures the Worker entry point, static assets, SPA fallback,
and Worker-first routing for the queue pages and manifest endpoint. Keep the
Worker name aligned with the existing `queue-for-you` deployment.

The Worker serves `/api/manifest` with a launch URL matching the guest queue
page and injects that manifest link into the initial queue-page HTML response.
On iPhone and iPad, guests can prepare a short-lived, single-use handoff before
adding the app to the Home Screen. The handoff rotates the guest access token
into the installed app's separate browser storage. Apply the reviewed
`20261209180000_guest_home_screen_handoff.sql` migration before enabling this
flow.

After deploying, keep the custom domain attached to the Worker and set the
production domain as the Supabase Auth Site URL. Add the production URL to
Supabase's redirect allow list; keep localhost URLs for development.

## Data access and retention

- Organizers can access only queues they own. Guest browser requests use narrowly scoped database functions; guests cannot read queue tables directly.
- Guests can see the queue title and their own entry details. Their management token is generated in the browser and only its hash is stored in the database. Keep the same browser's site data to retain access to a guest entry; there is no token recovery.
- Organizers can have up to three concurrent queues, including scheduled queues. A queue stops accepting joins when closed or after its expiration time. Ended queues and their entries are automatically deleted within about one hour after 24 hours have passed; organizers can also delete ended queues sooner.
- Queue joins are limited to 500 active waiting entries per queue.
- Organizers can schedule a queue to open later and set its end time. The end must be after the start and no more than 24 hours later. A scheduled public link can be shared before the queue opens; guest joins are rejected until its start time.

## Verification

Run `npm run build` for a TypeScript check and production frontend build. Run `npm run lint` for static linting. End-to-end behavior requires a configured Supabase project with the migrations applied.

## Current limitations

- Guest position refreshes periodically while the guest page is visible; guest updates do not use Realtime subscriptions.
- A guest entry cannot be recovered after clearing browser site data or switching devices.
- Automated data cleanup and an automated end-to-end test suite are not included.

# Queue email notifications

## Browser push notifications

Guests can enable browser push from their waiting screen. Push subscriptions are
saved through token-checked database functions; the VAPID private key stays in
Supabase Edge Function secrets. The notification title is the queue title and
the body does not include the guest name. On iPhone and iPad, guests must add
the site to the Home Screen and open the Home Screen app before enabling push.

To enable delivery:

1. Add `VITE_WEB_PUSH_PUBLIC_KEY` to the frontend environment (for local use,
   `app/.env.local`; in Workers Builds, configure it as a build environment variable) with
   the VAPID public key, then rebuild/redeploy the frontend.
2. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (for example,
   `mailto:you@example.com`), and `QUEUE_PUSH_WEBHOOK_SECRET` as Supabase Edge
   Function secrets. Use a newly generated random value for the webhook secret.
3. Apply `20261205120000_guest_web_push.sql` after reviewing it, then deploy the
   `send-guest-push` Edge Function.
4. In Supabase Database Webhooks, create an `INSERT` webhook for
   `queue_push_outbox` targeting `send-guest-push`, with an `x-webhook-secret`
   header matching `QUEUE_PUSH_WEBHOOK_SECRET`.

The public VAPID key may be exposed in frontend configuration; never put the
private key or webhook secret in a `VITE_` variable or source control.

Push delivery is best-effort. A browser or operating system may suppress
notifications, and guests can revoke permission in browser settings.

# Queue email notifications

Guests can opt in from their wait screen. The database adds a notification to
`queue_notification_outbox` when an opted-in guest becomes the first waiting
guest. The Edge Function sends that message through the Gmail account that
authorizes the app. It uses the narrow `gmail.send` OAuth scope and does not
read inbox messages.

To configure Gmail API delivery in a hosted Supabase project:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a
   project, enable the Gmail API, and configure the OAuth consent screen.
   Choose **External**, add your Gmail account as a test user, and create an
   OAuth client ID of type **Web application**. Add
   `https://developers.google.com/oauthplayground` as an authorized redirect
   URI.
2. Open the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground),
   open its settings, enable **Use your own OAuth credentials**, and enter the
   client ID and secret. Request only
   `https://www.googleapis.com/auth/gmail.send`, authorize your Gmail account,
   exchange the code, and copy the resulting refresh token.
3. Store `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`,
   `GMAIL_REFRESH_TOKEN`, and a long random
   `QUEUE_NOTIFICATION_WEBHOOK_SECRET` as Supabase Edge Function secrets. Keep
   them out of frontend environment variables and source control.
4. Deploy `send-queue-notification` with the Supabase CLI. In Supabase
   Database Webhooks, create an `INSERT` webhook on
   `public.queue_notification_outbox` targeting the deployed function URL and
   add an `x-webhook-secret` header with the same
   `QUEUE_NOTIFICATION_WEBHOOK_SECRET` value.
5. Apply the guest email notification migration before deploying the app.

While the Google OAuth consent screen is in **Testing**, Google expires the
refresh token after seven days for this Gmail scope, so you will need to
authorize it again periodically. Gmail marks `gmail.send` as a sensitive scope;
publishing the OAuth app for general use can require Google's verification.
See Google's [OAuth token guidance](https://developers.google.com/identity/protocols/oauth2)
and [Gmail scope guide](https://developers.google.com/workspace/gmail/api/auth/scopes).

The outbox records failed delivery details in `last_error`. The Gmail API sends
a plain text message with only the guest's name and queue title.

# PayPal tips

The pricing section embeds the PayPal Hosted Button configured in the PayPal
Dashboard. The public client ID and hosted button ID are in
`app/src/PayPalTipButton.tsx`; no PayPal secret is included in the frontend.
Configure amount entry, checkout return behavior, and live/test mode in PayPal's
Hosted Button settings. The optional thank-you message appears when PayPal
redirects back to the site with `?tip=success`.

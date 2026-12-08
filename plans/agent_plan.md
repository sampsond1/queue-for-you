# Simple Queue Implementation Plan

## Working agreement

- The user maintains `plans/design_doc.md` `plans/to_do.md`, and `plans/project_log.md`. Do not edit either file; ask the user to update them if implementation decisions need to be recorded there.
- Use this `agent_plan.md` as the source for the next implementation task. `plans/to_do.md` is the user's personal notes, not an agent implementation queue; do not choose work from it unless the user explicitly asks.
- Write every future database change as a local migration file for the user to review. Do not apply migrations to the hosted Supabase project until the user has reviewed the file and explicitly approved applying it.

## Progress (updated 2026-11-28)

- **Optional tips / PayPal (updated 2026-12-07):** Integrated the user's PayPal Hosted Payment Link into the pricing section as a single “Tip Me!” form button with card-payment and PayPal branding (`app/src/PayPalTipButton.tsx`). The earlier Hosted Buttons SDK, which rendered stacked funding buttons, was removed. The PayPal amount and return behavior are configured in PayPal; the optional pricing success message responds to `?tip=success`. `npm.cmd run build` passed after the single-button change. The frontend build is local; a GitHub Pages redeployment may still be needed to publish the latest frontend. Stripe Checkout was fully removed: deleted the deployed `create-tip-checkout` Edge Function and `STRIPE_SECRET_KEY` from the linked Supabase project (`oidktwanbtdamlvhjisn`, Simple Queue Backend), and removed its local function source, config entry, and documentation. PayPal is the active tip flow.

- **Step 1 complete:** Initialized the React + TypeScript + Vite app in `app/`, added environment examples and secret/build ignores, and set a 24-hour queue expiry default. The local Vite server was started successfully.
- **Step 2 complete:** Applied `20261127120000_initial_queue_schema.sql`, which creates the queue tables, owner RLS policies, and guest RPCs `join_queue`, `get_guest_entry`, and `cancel_guest_entry`.
- **Step 3 complete:** Added organizer sign-up/sign-in and queue creation, listing, rename, close, advance, remove, and reorder flows. Organizer mutations use the applied RPCs in `20261127130000_organizer_queue_actions.sql`.
- **Step 4 complete:** Added the public guest page, shareable links and QR codes, token-based join/lookup/cancel, and applied `20261128120000_public_queue_lookup.sql` for safe public queue details.
- **Step 5 in progress:** Organizer Realtime signaling was added and applied in `20261128130000_organizer_realtime_refresh.sql`; the organizer subscribes to owned queue changes. Guests refresh their token-protected position every 15 seconds while the page is visible, with manual refresh available. Concurrent queue mutations are serialized by queue-level locks, and reorder uses spaced numeric order keys with a re-spacing fallback.
- **Verification update (2026-11-28):** `npm.cmd run build` passes. The first build exposed a nullable Supabase client reference in the Realtime cleanup callback; this was fixed by capturing the checked client. `npm.cmd run lint` completes with three `react(set-state-in-effect)` warnings in `App.tsx`. The user reports that guest and organizer flows work and organizer updates appear instant. Manual offline/online check showed updates pause offline and resume online. The initial network event handling left the status stuck at “Connecting”; added a bounded poll of the Supabase channel state after reconnect, plus organizer data refresh. The production build passes with this update. The user also reports the concurrent update check passed.
- **Public join abuse bound added and applied:** Migration `20261128140000_waiting_queue_capacity.sql` rejects joins after 500 active waiting entries in a queue; the guest page displays a clear full-queue message. Applied to the linked Supabase project and confirmed in the remote migration list.
- **Privacy/usability review:** Guest endpoints expose only queue details or the token owner's entry; guests have no direct table grants, organizer entry reads omit the token hash, and owner RLS scopes organizer access. Guest names are rendered as text. Malformed IDs/tokens are validated by the RPCs. Documented that expiration stops joins but does not delete data; owners can permanently delete ended queues. Setup, key handling, data access, retention, and known limitations are documented in `app/README.md`.
- **Scheduled queue windows:** Organizer creation supports a start/end time, enforces future start and a positive window no longer than 24 hours in the client, and derives a scheduled state for pre-open queues. Public details expose only the start/end and status; the join RPC rejects attempts before start. Guest pages show the opening time and refresh at the scheduled start. Migration `20261130120000_scheduled_queue_windows.sql` adds the start timestamp and database window constraints; applied to the linked Supabase project and confirmed in the remote migration list.
- **Step 5 browser check complete:** The user confirmed that after the reconnect status fix the indicator behaves correctly. The user also confirmed concurrent queue updates passed.
- **Browser push notifications:** Added guest wait-screen opt-in and disable controls, permission guidance, iOS/iPadOS Add to Home Screen instructions with a Share icon, service worker, and web app manifest. Push payload uses the queue title and excludes the guest name. VAPID credentials and subscriptions are stored server-side; a guest-token-checked RPC manages subscriptions. Rejoining attaches an existing browser subscription to the newly created entry. The push outbox enqueues at most one notification per entry when it is subscribed and reaches the front. Migration `20261205120000_guest_web_push.sql` was applied to the linked Supabase project and recorded in remote migration history; `send-guest-push` was deployed, and the user configured its database webhook. Email notification migration remains pending. GitHub Pages workflow now passes `VITE_WEB_PUSH_PUBLIC_KEY`; a previous Pages deployment failed after artifact upload, so a successful frontend deployment and end-to-end push check remain pending.
- **Step 8 deployment preparation:** Added GitHub Pages base-path routing, a `404.html` SPA fallback, a Pages Actions workflow, and deployment setup instructions in `app/README.md`. A Pages workflow built and uploaded its artifact, but the deployment status check failed with “Deployment failed, try again later.” The workflow now passes `VITE_WEB_PUSH_PUBLIC_KEY` to the frontend build. A successful deployment and hosted organizer-to-guest/push verification remain pending.

## Product target

Build a responsive web app that lets an organizer create and manage a temporary queue and lets a guest join from a link or QR code without installing anything. Prioritize a reliable queue workflow. Defer SMS, browser push, analytics, and advanced customization until the core app works.

## Proposed stack

- React + TypeScript + Vite for the client.
- Supabase Postgres for persistent queue data, Supabase Auth for organizer accounts, Row Level Security (RLS) for access control, and Realtime for live updates.
- Supabase Edge Functions for privileged operations and email delivery if email is included.
- Static hosting for the client (GitHub Pages is adequate for a prototype); keep Supabase as the backend.

## Working approach

Implement one vertical slice at a time: schema/policies, organizer action, guest action, then live behavior. Keep the MVP deployable after each milestone. Before adding a feature, check that it supports the core “create quickly, join quickly, manage the line” goal. Track decisions and completed work in `plans/project_log.md` as implementation proceeds.

## Future Implementation Notes

- Future email-notification implementation: investigate using Zoho, Resend, and a custom Cloudflare domain; enable sending only after choosing a cost-effective setup. The queue joiner email option is currently grayed out and explains the cost; retain that message until notifications are available.

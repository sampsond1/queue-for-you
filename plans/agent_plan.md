# Simple Queue Implementation Plan

## Working agreement

- The user maintains `plans/design_doc.md` and `plans/project_log.md`. Do not edit either file; ask the user to update them if implementation decisions need to be recorded there.
- Use this `agent_plan.md` as the source for the next implementation task. `plans/to_do.md` is the user's personal notes, not an agent implementation queue; do not choose work from it unless the user explicitly asks.
- Write every future database change as a local migration file for the user to review. Do not apply migrations to the hosted Supabase project until the user has reviewed the file and explicitly approved applying it.

## Progress (updated 2026-11-28)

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
- **Step 8 deployment preparation:** Added GitHub Pages base-path routing, a `404.html` SPA fallback, a Pages Actions workflow, and deployment setup instructions in `app/README.md`. The production build passes. Actual publication is pending repository Pages setup, Actions variables, Supabase Auth redirect configuration, and permission to push the currently uncommitted app changes; no deployment has been published yet.
- **Next:** Complete GitHub Pages and Supabase Auth configuration, then publish and verify the hosted organizer-to-guest flow.

## Product target

Build a responsive web app that lets an organizer create and manage a temporary queue and lets a guest join from a link or QR code without installing anything. Prioritize a reliable queue workflow. Defer SMS, browser push, analytics, and advanced customization until the core app works.

## Proposed stack

- React + TypeScript + Vite for the client.
- Supabase Postgres for persistent queue data, Supabase Auth for organizer accounts, Row Level Security (RLS) for access control, and Realtime for live updates.
- Supabase Edge Functions for privileged operations and email delivery if email is included.
- Static hosting for the client (GitHub Pages is adequate for a prototype); keep Supabase as the backend.

## Implementation sequence

### 1. Confirm scope and project setup

- Inspect the starter repository, existing code, and available scripts before choosing file structure or adding dependencies.
- Set the MVP boundary: organizer sign-in, create/close a queue, share a guest link/QR code, join with a name, view position, cancel, and organizer reorder/remove/advance controls.
- Decide queue lifecycle defaults: queues expire after a chosen period or are manually closed; guests are identified by a generated unguessable token stored in their browser.
- Default queues to expire 24 hours after creation; organizers can close them sooner. Closed or expired queues cannot accept joins. Guests can manage their own spot with a cryptographically random token retained in that browser; only a hash is stored server-side.
- Initialize the React/TypeScript app only if the repository does not already contain one; add environment variable examples without committing secrets.

**Done when:** the app starts locally, the chosen MVP and defaults are documented, and credentials are not stored in source control.

### 2. Define the database and access model

Create migrations for:

- `queues`: id, owner user id, title, status, created/expiry timestamps, and guest visibility/notification settings as needed.
- `queue_entries`: id, queue id, display name, position or ordering key, status, created timestamp, and a hashed guest management token (never expose the raw token to other guests).

Add indexes for queue lookups and ordered entries. Use database constraints for valid statuses and relationships. Add RLS policies so organizers can access only their queues; guests can perform only the intended public join/read/cancel actions. Keep privileged changes behind narrowly scoped database functions or Edge Functions where public RLS policies would otherwise be too broad. Avoid exposing email or phone fields to other guests.

**Done when:** migrations apply to a fresh Supabase project and each organizer/guest operation has an explicit authorization rule.

### 3. Build organizer account and queue management

- Add sign-up, sign-in, sign-out, and a protected organizer area using Supabase Auth.
- Add queue creation with a clear title and expiration/close behavior.
- Show active and closed queues; let the owner open, close, rename, and expire a queue.
- Create an organizer queue view that lists guests in order and supports remove, move up/down or reorder, and advance-to-next actions.
- Confirm destructive actions and show clear empty, loading, and error states.

**Done when:** an organizer can create and control a queue from a phone or desktop, and a different account cannot manage it.

### 4. Build the guest join flow

- Create a public queue landing page reachable through a stable URL.
- Show enough queue information for guests to confirm they have the right queue and whether it is open.
- Join with a display name; validate inputs and prevent joining closed or expired queues.
- Issue a high-entropy guest management token and retain it locally so the same guest can view their spot or cancel. Store only a hash server-side.
- Show current position, status, and a cancel action. Do not reveal other guests' personal contact information; honor the organizer's choice about whether names or the full queue are visible.
- Generate a QR code pointing to the public join URL and provide copy/share controls for the organizer.

**Done when:** a guest can join and manage their own entry without an account, including after refreshing the page on the same device.

### 5. Make queue updates correct and live

- Define a single ordering rule and implement join, cancel, remove, advance, and reorder consistently.
- Use transactions or database functions for mutations that change multiple positions, so concurrent joins/cancellations do not produce duplicate or stale ordering.
- Subscribe organizer and guest views to relevant Supabase Realtime changes; retain a refresh/reconnect path if the connection drops.
- Recompute each guest's position from active entries rather than trusting a stale stored number. Handle simultaneous organizer actions and duplicate submissions safely.

**Done when:** multiple clients see updates promptly and queue order remains valid after concurrent changes and reconnects.

### 6. Add expiration and optional notifications

- First implement expiration checks in app operations so an expired queue cannot accept new entries or notify guests as active.
- Add scheduled cleanup only if required by hosting/database capabilities; prefer marking queues expired and deleting data according to a documented retention policy.
- If time permits, add one notification channel first (email). Trigger it from a trusted server-side function when a guest becomes first, and prevent duplicate sends on retries.
- Treat SMS, customizable message templates, and browser push as later work; each adds provider setup, cost, consent, and delivery edge cases.

**Done when:** expired queues behave consistently, and any enabled notification is sent only for the intended transition and does not expose credentials in the client.

### 7. Review privacy, abuse limits, and usability

- Check all public routes and database policies for unintended access to organizer data or other guests' contact details.
- Add basic input validation, rate limits or spam controls for public joins, and safe handling for malformed queue IDs/tokens.
- Make the join flow usable on narrow screens and with keyboard/screen-reader basics; show helpful feedback for closed queues, network errors, and lost guest tokens.
- Document what happens to queue data after expiration and provide a way for organizers to delete a queue.

**Done when:** the public surface has bounded permissions, clear failure states, and a usable mobile join flow.

### 8. Deploy and hand off

- Configure production Supabase schema, RLS, Auth redirect URLs, and secrets; deploy the static frontend and connect a domain if desired.
- Verify environment separation and ensure service-role keys and email provider keys remain server-side.
- Document local setup, migrations, deployment steps, and known MVP limitations in the repository.

**Done when:** a clean checkout can be configured from the docs and the deployed app completes the organizer-to-guest flow.

## Working approach

Implement one vertical slice at a time: schema/policies, organizer action, guest action, then live behavior. Keep the MVP deployable after each milestone. Before adding a feature, check that it supports the core “create quickly, join quickly, manage the line” goal. Track decisions and completed work in `plans/project_log.md` as implementation proceeds.

## Future Implementation Notes

- Future email-notification implementation: investigate using Zoho, Resend, and a custom Cloudflare domain; enable sending only after choosing a cost-effective setup. The queue joiner email option is currently grayed out and explains the cost; retain that message until notifications are available.
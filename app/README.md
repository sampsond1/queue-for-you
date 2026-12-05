# Queue for You

A React, TypeScript, and Vite app backed by Supabase. Organizers create and manage queues; guests join through a public link without creating an account.

## Local setup

1. Create a Supabase project and apply the SQL files in `../supabase/migrations/` in filename order. The SQL files are reviewable migrations; applying them to a hosted project is a separate, deliberate step.
2. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the Supabase project.
3. From this directory, run `npm install` and `npm run dev`.

Use only the Supabase publishable key in the browser. Never put a service-role key in a `VITE_` variable or client code.

## GitHub Pages deployment

The repository is configured for the project site `https://sampsond1.github.io/queue-for-you/`.

1. In the GitHub repository, enable **Settings → Pages → Build and deployment → GitHub Actions**.
2. Add repository Actions variables named `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. The publishable key is intended for browser use; do not add a service-role or secret key.
3. In Supabase **Authentication → URL Configuration**, set the Site URL to `https://sampsond1.github.io/queue-for-you/` and allow that URL as a redirect. Keep any local development redirect URLs you use.
4. Push the app and `.github/workflows/pages.yml` to `main`, or start the workflow manually from the Actions tab. The workflow builds the app and publishes `app/dist`.

Queue links include the `/queue-for-you/` project path. The build emits a `404.html` fallback so direct guest links load under GitHub Pages.

## Data access and retention

- Organizers can access only queues they own. Guest browser requests use narrowly scoped database functions; guests cannot read queue tables directly.
- Guests can see the queue title and their own entry details. Their management token is generated in the browser and only its hash is stored in the database. Keep the same browser's site data to retain access to a guest entry; there is no token recovery.
- A queue stops accepting joins when closed or after its expiration time. Expiration does not automatically delete queue data. Queue details and entries remain until the organizer deletes the ended queue; deletion permanently removes its entries too.
- Queue joins are limited to 500 active waiting entries per queue.
- Organizers can schedule a queue to open later and set its end time. The end must be after the start and no more than 24 hours later. A scheduled public link can be shared before the queue opens; guest joins are rejected until its start time.

## Verification

Run `npm run build` for a TypeScript check and production frontend build. Run `npm run lint` for static linting. End-to-end behavior requires a configured Supabase project with the migrations applied.

## Current limitations

- Guest position refreshes periodically while the guest page is visible; guest updates do not use Realtime subscriptions.
- A guest entry cannot be recovered after clearing browser site data or switching devices.
- Email notifications, automated data cleanup, and an automated end-to-end test suite are not included.

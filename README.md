# YASH BEER SHOP Management System

A responsive beer shop management application built with React, Vite and Supabase.

## Features
- Email/password sign-in with database-backed shop roles.
- Dashboard for sales, profit and expenses.
- Godown inventory, fridge stock and barcode-based sales.
- Opening-stock setup, purchases and stock transfers.
- Expense entry and business reports.
- Super Admin catalogue and scanner settings.
- Supabase Realtime updates.
- Offline scan queue with safe synchronization and cancellation.
- Shop-wide phone push notifications for completed sales.

## Local development
1. Install Node.js 22 or later.
2. Copy `.env.example` to `.env.local`.
3. Set a private `VAPID_PRIVATE_KEY` locally; never commit it.
4. Install dependencies with `npm install`.
5. Run tests with `npm test` and start with `npm run dev`.

## Environment variables
Browser/build-time variables:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_VAPID_PUBLIC_KEY`

Server-only variables for `api/notify-sale.js`:
- `VAPID_PRIVATE_KEY` — secret; never use a `VITE_` prefix or commit it.
- `VAPID_SUBJECT` — a valid contact URI, for example the production app URL.

Only the Supabase publishable key and VAPID public key belong in the browser. Never expose a Supabase service-role/secret key or the VAPID private key in frontend code.

## Production deployment
The production app is hosted on Vercel and connected to this repository's `main` branch.

- Framework: Vite
- Build command: `npm run build`
- Output directory: `dist`
- Node.js: 22.x

Set all five variables above in Vercel for Production, Preview and Development. Keep `VAPID_PRIVATE_KEY` encrypted and server-only. A push to `main` runs the GitHub Actions checks and triggers the connected Vercel deployment.

When the VAPID key pair is rotated, each phone must enable phone alerts again once so its browser subscription is registered with the current public key. Then use the in-app test notification before relying on live sale alerts.

## Shop accounts
The existing approved shop accounts are managed by Supabase Auth and the database role profile. Do not add passwords, service keys or account credentials to this repository.

## Database and security
The connected Supabase project is the source of truth. It contains the application schema and migrations. Public tables use row-level security and role-aware policies; internal write routines are kept in the non-exposed `private` schema. Do not recreate or reset the live schema from a partial local export.

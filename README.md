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

## Local development
1. Install Node.js 20 or later.
2. Copy `.env.example` to `.env.local`.
3. Install dependencies with `npm install`.
4. Start the app with `npm run dev`.

Required browser environment variables:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Only the Supabase publishable key belongs in the browser. Never expose a service-role key or secret key in frontend code.

## Production deployment
The production app is hosted on Vercel and connected to this repository's `main` branch.

- Framework: Vite
- Build command: `npm run build`
- Output directory: `dist`
- Node.js: 22.x

Set the two environment variables above in Vercel for Production, Preview and Development as needed. A push to `main` runs the GitHub Actions checks and triggers the connected Vercel deployment.

## Shop accounts
The existing approved shop accounts are managed by Supabase Auth and the database role profile. Do not add passwords, service keys or account credentials to this repository.

## Database and security
The connected Supabase project is the source of truth. It contains the application schema and migrations. Public tables use row-level security and role-aware policies; internal write routines are kept in the non-exposed `private` schema. Do not recreate or reset the live schema from a partial local export.

## Product images
The `public/products` and `public/icons` assets are application assets. Keep them in the repository unless the corresponding UI references are intentionally removed.

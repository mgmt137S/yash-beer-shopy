# YASH BEER SHOP Management System

A responsive Beer Shop Management application built with React, Vite and Supabase.

## Features
- Secure email/password login with database-backed roles.
- Dashboard with total product profit, expenses and live latest sales.
- Godown inventory shown in full cases; fridge stock remains internal for barcode sales.
- Simplified scanner status test and automatic barcode sales with a short success popup.
- Barcode sale through an atomic Postgres function with idempotency.
- Opening stock setup, godown purchase and transfer workflows.
- Expense entry and business reports.
- Super Admin scanner settings and catalogue controls.
- Supabase Realtime for shared shop updates.

## Local development
1. Use a supported OS and current browser. Windows 7 / 32-bit is obsolete and cannot be considered safe for a production login.
2. Install Node.js 20 or later.
3. Copy `.env.example` to `.env.local`.
4. Run `npm install`, then `npm run dev`.

The app uses only the public Supabase publishable key in the browser. Never put a service-role or secret key in the frontend.

## Deployment
Netlify build command: `npm run build`
Publish directory: `dist`
Required environment variables:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

The Netlify SPA redirect is included in `netlify.toml`.

## Accounts
Only these emails are allowed by the Supabase Auth trigger:
- sAdmin@gmail.com — Super Admin
- mgmt.retailhub@gmail.com — Management

Create the accounts through the app signup flow or secure Supabase invitation. The app does not create or store passwords.

## Database
The connected Supabase project is the source of truth. Its schema contains products, inventory balances, sales and price snapshots, expenses, purchases, stock ledger, scanner settings/events, setup state and audit logs. All public-schema tables have RLS enabled.

## Product photos
Use genuine product photos supplied by the shop. Current catalogue cards use clean placeholders until images are matched and optimized.


## Database security layout
Internal write routines are kept in the non-exposed `private` schema. The app calls public `SECURITY INVOKER` wrappers that check the signed-in shop profile and role. Anonymous execute access is revoked. The live Supabase database is the source of truth; the migration note in this repo is not a replayable full SQL export.

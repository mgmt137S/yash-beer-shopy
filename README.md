# YASH BEER SHOP Management System

Responsive shop-management web application built with React, Vite and Supabase.

## Current implementation
- Supabase email/password authentication and database-backed roles
- Dashboard with real sales, gross profit, expenses and net profit
- Fridge and godown inventory views
- Barcode scanner diagnostic (diagnostic mode never creates a sale)
- Idempotent barcode sales through the existing Postgres RPC
- One-time opening stock setup through the existing locked RPC
- Godown purchase and fridge transfer workflows
- Expense entry, reporting views and protected scanner settings

## Local development
1. Install Node.js 20+ on a supported operating system.
2. Copy `.env.example` to `.env.local` and fill in the Supabase URL and publishable key.
3. Run `npm install`, then `npm run dev`.

The app requires HTTPS in deployment. Never put a Supabase service-role key in browser code.

## Browser support
Windows 7 / 32-bit systems are obsolete and modern browsers may no longer receive security updates. Do not weaken HTTPS or authentication for compatibility. Use a supported Windows version and current browser for secure operation.

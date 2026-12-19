# Medieco App

Responsive Medieco platform containing two connected interfaces:

- **Customer PWA** — Bloom Care products, configurable boxes, cart, checkout, orders, delivery tracking, affiliate features and profile tools.
- **Administration portal** — operational dashboards, orders, payments, products, inventory, affiliates, users and settings.

## Requirements

- Node.js 20 or newer
- npm 10 or newer
- Supabase project configuration

## Local setup

```bash
cp .env.example .env
npm ci
npm run dev
```

## Production build

```bash
npm run build
```

For a manual deploy to `medieco.my`, deploy the app build with `dist/index.html` as `app-shell.html`. Upload `deployment/hostinger/medieco-home.html` and `deployment/hostinger/.htaccess` to the document root. The homepage uses the existing Medieco logo from `public/`. Deploy BloomCare under `/bloomcare/` using [the BloomCare deployment instructions](medieco-bloomcare-site/README.md).

## Security

Never commit `.env`, Supabase service-role keys, CHIP secrets, Hostinger credentials or GitHub deployment secrets.

See `docs/SECURITY-AUDIT.md` before public release.

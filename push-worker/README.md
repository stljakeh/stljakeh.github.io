# STL Sports Ledger Push Relay (Cloudflare Worker — Free Tier)

GitHub Pages serves static files only and cannot sign Web Push requests with a private VAPID key or run background game polling. Deploy this zero-dependency Cloudflare Worker once (free tier: 100k requests/day, 2-minute cron triggers, Workers KV) so your `https://stljakeh.github.io` iOS Home Screen PWA receives real push notifications.

## Setup (takes ~2 minutes)

1. From inside `push-worker/`, log in to Cloudflare and create a KV namespace:
   ```bash
   npx wrangler login
   npx wrangler kv namespace create PUSH_KV
   ```
   Copy the generated `id` into `push-worker/wrangler.toml`.

2. Generate a VAPID keypair (run from the repo root):
   ```bash
   node -e "import('web-push').then(w => console.log(w.generateVAPIDKeys()))"
   ```

3. Store the VAPID keys as encrypted Cloudflare secrets:
   ```bash
   npx wrangler secret put VAPID_PUBLIC_KEY
   npx wrangler secret put VAPID_PRIVATE_KEY
   ```

4. Deploy the worker:
   ```bash
   npx wrangler deploy
   ```
   Wrangler prints your live URL, e.g. `https://stl-push-relay.<your-subdomain>.workers.dev`.

5. Connect your GitHub Pages site:
   - Either paste that URL once into `PUSH_API_BASE` inside `Sports/js/config.js` and push to GitHub (recommended so all devices connect automatically),
   - **Or** open **Alerts** on your iPhone Home Screen app and paste the URL directly into the **Push Relay URL** field.

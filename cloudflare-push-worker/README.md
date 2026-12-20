# Cloudflare Web Push Worker — Setup Checklist

The frontend Alerts sheet and service worker push handlers are already wired into St. Louis Sports Ledger. When you are ready to turn live notifications on, run these steps once from `cloudflare-push-worker/`:

1. **Create the KV namespace** for subscriptions and alert de-duplication:
   ```bash
   npx wrangler kv namespace create SUBSCRIPTIONS
   ```
   Paste the returned `id` into `wrangler.toml`.

2. **Update `ALLOWED_ORIGINS`** in `wrangler.toml` to include your live Cloudflare Pages domain (e.g. `https://your-site.pages.dev` or custom domain).

3. **Generate VAPID keys** (keeps your private key out of git):
   ```bash
   node generate-vapid.mjs
   ```

4. **Upload secrets to Cloudflare**:
   ```bash
   npx wrangler secret put VAPID_PUBLIC_KEY
   npx wrangler secret put VAPID_PRIVATE_KEY
   npx wrangler secret put VAPID_SUBJECT   # e.g. mailto:you@example.com
   ```

5. **Deploy the Worker**:
   ```bash
   npx wrangler deploy
   ```
   Copy the deployed `https://stl-ledger-push.<your-subdomain>.workers.dev` URL, open the **Alerts** button in the app menu, paste the Worker URL, tap **Connect**, choose your teams/events, and tap **Enable alerts**.

> **iPhone / iPad:** Apple requires opening the app from your **Home Screen icon** (added via Safari → Share → Add to Home Screen) to enable Web Push alerts.

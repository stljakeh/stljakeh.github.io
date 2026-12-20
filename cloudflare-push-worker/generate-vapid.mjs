#!/usr/bin/env node
/**
 * Generate a P-256 VAPID keypair compatible with cloudflare-push-worker/worker.js
 * and Web Push PushManager.subscribe({ applicationServerKey }).
 *
 * Usage:
 *   node cloudflare-push-worker/generate-vapid.mjs
 */
function b64url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const kp = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);

const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);

console.log('VAPID_PUBLIC_KEY=' + b64url(pubRaw));
console.log('VAPID_PRIVATE_KEY=' + privJwk.d);
console.log('\nStore these as Cloudflare Worker secrets (never commit them):');
console.log('  npx wrangler secret put VAPID_PUBLIC_KEY');
console.log('  npx wrangler secret put VAPID_PRIVATE_KEY');
console.log('  npx wrangler secret put VAPID_SUBJECT');

// Cloudflare Pages serves 404.html for any path that has no file. A copy of the app's index.html there gives every
// deep link (/join/<token>, /reset-password, /confirm-email, ...) the app, without a "/* /index.html 200" rewrite,
// which Cloudflare reports as a redirect loop and ignores. Run after the web export: node scripts/spa-fallback.mjs apps/app/dist
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const dist = process.argv[2];
if (!dist || !existsSync(path.join(dist, 'index.html'))) throw new Error('usage: node scripts/spa-fallback.mjs <export folder containing index.html>');
copyFileSync(path.join(dist, 'index.html'), path.join(dist, '404.html'));
console.log('404.html written (SPA fallback for deep links)');

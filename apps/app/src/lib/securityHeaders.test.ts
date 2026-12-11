/// <reference types="node" />
import { createHash } from 'node:crypto';
import fs, { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The production headers (Cloudflare Pages reads apps/app/public/_headers) must stay in step with the page they protect. */
const read = (f: string) => readFileSync(new URL(`../../public/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const headers = read('_headers');
const csp = /Content-Security-Policy: (.*)/.exec(headers)?.[1] ?? '';

describe('production security headers', () => {
  it('the page\'s one inline script is allowed by its hash (so scripts can otherwise only come from the site itself)', () => {
    const html = read('index.html');
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1] as string);
    expect(inline).toHaveLength(1);
    const hash = `'sha256-${createHash('sha256').update(inline[0]!).digest('base64')}'`;
    expect(csp).toContain(hash);
    expect(/script-src [^;]*'unsafe-(inline|eval)'/.test(csp)).toBe(false);
  });
  it('locks down framing, plugins, base URL and forms, and sends only the origins the app needs', () => {
    for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'", 'upgrade-insecure-requests']) expect(csp).toContain(d);
    const connect = /connect-src ([^;]*)/.exec(csp)?.[1] ?? '';
    expect(connect.split(' ').sort()).toEqual(["'self'", 'https://*.supabase.co', 'https://geocoding-api.open-meteo.com', 'wss://*.supabase.co']);
  });
  it('sends the standard hardening headers and caches only fingerprinted files for long', () => {
    for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options: nosniff', 'Referrer-Policy', 'Permissions-Policy', 'X-Frame-Options: DENY']) expect(headers).toContain(h);
    expect(headers).toMatch(/\/_expo\/static\/\*\n  Cache-Control: public, max-age=31536000, immutable/);
    expect(headers).not.toMatch(/\/index\.html[\s\S]*immutable/);
  });
  it('deep links are served the app by a 404.html copy of index.html (no redirect rule, which Cloudflare reports as a loop)', () => {
    expect(fs.existsSync(new URL('../../public/_redirects', import.meta.url))).toBe(false);
    const build = readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8');
    expect(build).toContain('node scripts/spa-fallback.mjs apps/app/dist');
    expect(readFileSync(new URL('../../../../scripts/spa-fallback.mjs', import.meta.url), 'utf8')).toContain('404.html');
  });
});

// Renders the TripMate logo / app icon set from the SVG sources in apps/app/assets/brand.
// Usage: node scripts/render-brand-assets.mjs   (needs Microsoft Edge; uses playwright-core)
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = resolve(root, 'apps/app/assets');
const brand = resolve(assets, 'brand');
mkdirSync(brand, { recursive: true });

const defs = `<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#16342A"/><stop offset="1" stop-color="#0E1C2A"/></linearGradient>
  <radialGradient id="glow" cx="0.3" cy="0.2" r="0.8"><stop offset="0" stop-color="#2E6B58" stop-opacity="0.55"/><stop offset="1" stop-color="#2E6B58" stop-opacity="0"/></radialGradient>
  <linearGradient id="case" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#5E9B7D"/><stop offset="1" stop-color="#315A46"/></linearGradient>
  <linearGradient id="strap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#27493A"/><stop offset="1" stop-color="#1F3A2E"/></linearGradient>
  <linearGradient id="pin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F6C98A"/><stop offset="1" stop-color="#E08F5C"/></linearGradient>
  <linearGradient id="card" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D5E6E0"/></linearGradient>
  <linearGradient id="teal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7FD6CB"/><stop offset="1" stop-color="#2E9C93"/></linearGradient>
</defs>`;

const pinPath = 'M512 330C447 330 396 381 396 445C396 530 512 640 512 640C512 640 628 530 628 445C628 381 577 330 512 330Z';
const caseRect = '<rect x="222" y="372" width="580" height="420" rx="96"';
const handle = '<path d="M408 380V318Q408 276 450 276H574Q616 276 616 318V380" fill="none" stroke="#9FD8CC" stroke-width="38" stroke-linecap="round"/>';

function art() {
  return `${handle}
  ${caseRect} fill="url(#case)"/>
  <path d="M222 468A96 96 0 0 1 318 372H706A96 96 0 0 1 802 468Z" fill="#fff" opacity="0.10"/>
  <rect x="318" y="372" width="48" height="420" fill="url(#strap)" opacity="0.55"/>
  <rect x="658" y="372" width="48" height="420" fill="url(#strap)" opacity="0.55"/>
  <path d="${pinPath}" fill="url(#pin)"/><circle cx="512" cy="446" r="44" fill="#1F3A2E"/>
  <rect x="196" y="650" width="210" height="170" rx="40" fill="url(#card)"/>
  <path d="M232 700l20 20 36-40" fill="none" stroke="#2E9C93" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="304" y="700" width="68" height="14" rx="7" fill="#9AB5AC"/>
  <path d="M232 764l20 20 36-40" fill="none" stroke="#2E9C93" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="304" y="764" width="48" height="14" rx="7" fill="#9AB5AC"/>
  <circle cx="742" cy="730" r="118" fill="#0F2420"/>
  <circle cx="742" cy="730" r="98" fill="url(#teal)"/>
  <path d="M742 730V632A98 98 0 0 1 833 767Z" fill="#F0A868"/>
  <circle cx="742" cy="730" r="48" fill="#0F2420"/>`;
}

function monoArt() {
  return `<mask id="m" maskUnits="userSpaceOnUse" x="-200" y="-200" width="1500" height="1500">
    <rect x="-200" y="-200" width="1500" height="1500" fill="#000"/>
    <g fill="#fff"><path d="M408 380V318Q408 276 450 276H574Q616 276 616 318V380" fill="none" stroke="#fff" stroke-width="38" stroke-linecap="round"/>${caseRect}/>
    <rect x="196" y="650" width="210" height="170" rx="40"/><circle cx="742" cy="730" r="118"/></g>
    <path d="${pinPath}" fill="#000"/><circle cx="512" cy="446" r="40" fill="#fff"/>
    <circle cx="742" cy="730" r="98" fill="#000"/><circle cx="742" cy="730" r="80" fill="#fff"/><circle cx="742" cy="730" r="40" fill="#000"/>
    <path d="M742 730V640M742 730L825 765" stroke="#000" stroke-width="12" fill="none"/>
    <g fill="none" stroke="#000" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"><path d="M232 700l20 20 36-40M232 764l20 20 36-40"/></g>
    <g fill="#000"><rect x="304" y="700" width="68" height="14" rx="7"/><rect x="304" y="764" width="48" height="14" rx="7"/></g>
  </mask>
  <rect x="-200" y="-200" width="1500" height="1500" fill="#fff" mask="url(#m)"/>`;
}

const svg = (vb, inner, extraDefs = defs) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="1024" height="1024">${extraDefs}${inner}</svg>`;
// Content spans ~196..860 x 276..848; centre it in the 66% safe zone by scaling about the canvas centre.
const fit = (s) => `<g transform="translate(512 512) scale(${s}) translate(-512 -562)">${art()}</g>`;
const bgRect = '<rect width="1024" height="1024" fill="url(#bg)"/><rect width="1024" height="1024" fill="url(#glow)"/>';

const sources = {
  'icon.svg': svg('0 0 1024 1024', `${bgRect}${fit(1.12)}`),
  'android-foreground.svg': svg('0 0 1024 1024', fit(0.9)),
  'android-background.svg': svg('0 0 1024 1024', bgRect),
  'android-monochrome.svg': svg('0 0 1024 1024', `<g transform="translate(512 512) scale(0.9) translate(-512 -562)">${monoArt()}</g>`),
  // Simplified in-app mark: suitcase with a pin, no secondary shapes. Tight viewBox, transparent.
  'mark.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="196 250 632 570" width="632" height="570">${defs}${handle}${caseRect} fill="url(#case)"/><path d="M222 468A96 96 0 0 1 318 372H706A96 96 0 0 1 802 468Z" fill="#fff" opacity="0.10"/><path d="${pinPath}" transform="translate(0 40) scale(1)" fill="url(#pin)"/><circle cx="512" cy="486" r="44" fill="#1F3A2E"/></svg>`,
};
for (const [n, s] of Object.entries(sources)) writeFileSync(resolve(brand, n), s);

const browser = await chromium.launch({ channel: 'msedge', headless: true });
async function render(file, size, out, transparent = true, fitMark = false) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const body = readSvg(file);
  const html = `<html><body style="margin:0;background:transparent">${fitMark
    ? `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center">${body.replace(/width="\d+" height="\d+"/, `width="${size}" height="${Math.round(size * 570 / 632)}"`)}</div>`
    : body.replace(/width="1024" height="1024"/, `width="${size}" height="${size}"`)}</body></html>`;
  await page.setContent(html);
  await page.screenshot({ path: out, omitBackground: transparent });
  await page.close();
}
import { readFileSync } from 'node:fs';
const readSvg = (f) => readFileSync(resolve(brand, f), 'utf8');

await render('icon.svg', 1024, resolve(assets, 'icon.png'), false);
await render('android-foreground.svg', 1024, resolve(assets, 'android-icon-foreground.png'));
await render('android-background.svg', 1024, resolve(assets, 'android-icon-background.png'), false);
await render('android-monochrome.svg', 1024, resolve(assets, 'android-icon-monochrome.png'));
await render('icon.svg', 48, resolve(assets, 'favicon.png'), false);
await render('icon.svg', 180, resolve(root, 'apps/app/public/apple-touch-icon.png'), false);
await render('mark.svg', 64, resolve(brand, 'mark-64.png'), true, true);
await render('mark.svg', 128, resolve(brand, 'mark-128.png'), true, true);
await render('mark.svg', 192, resolve(brand, 'mark-192.png'), true, true);
await browser.close();
console.log('Brand assets rendered.');

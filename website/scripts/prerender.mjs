// Writes one static HTML file per route (SEO + Open Graph), plus sitemap.xml and robots.txt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const { render, META } = await import(pathToFileURL(path.join(root, 'dist-ssr', 'entry-server.js')).href);
const env = fs.existsSync(path.join(root, '.env.local')) ? fs.readFileSync(path.join(root, '.env.local'), 'utf8') : '';
// VITE_SITE_URL wins; on Netlify the primary domain arrives as URL, so a custom domain is picked up without any setting.
const site = (process.env.VITE_SITE_URL || env.match(/^VITE_SITE_URL=(.+)$/m)?.[1] || process.env.URL || '').trim().replace(/\/$/, '');
if (!site) console.warn('NOTE: no site address (VITE_SITE_URL, or Netlify URL), so canonical, og:url, og:image and sitemap.xml are left out of this build.');

const NOINDEX = new Set(['/404', '/crm']);
const shell = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const esc = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
for (const [route, m] of Object.entries(META)) {
  const url = site + (route === '/' ? '/' : route);
  const abs = !!site;
  const head = [
    `<title>${esc(m.title)}</title>`,
    `<meta name="description" content="${esc(m.description)}" />`,
    NOINDEX.has(route) ? '<meta name="robots" content="noindex" />' : abs ? `<link rel="canonical" href="${url}" />` : '',
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="Cognitive Systems" />',
    `<meta property="og:title" content="${esc(m.title)}" />`,
    `<meta property="og:description" content="${esc(m.description)}" />`,
    abs ? `<meta property="og:url" content="${url}" />` : '',
    abs ? `<meta property="og:image" content="${site}/og.png" />` : '',
    '<meta name="twitter:card" content="summary_large_image" />',
  ].filter(Boolean).join('\n    ');
  const html = shell.replace('<!--head-->', () => head).replace('<div id="root"><!--app-->', () => `<div id="root" data-route="${route}">${render(route)}`);
  const file = route === '/' ? 'index.html' : route === '/404' ? '404.html' : route.slice(1) + '/index.html';
  fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
  fs.writeFileSync(path.join(dist, file), html);
}
const urls = Object.keys(META).filter(r => !NOINDEX.has(r)).map(r => `  <url><loc>${site}${r}</loc></url>`).join('\n');
if (site) fs.writeFileSync(path.join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
fs.writeFileSync(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /crm\n${site ? `Sitemap: ${site}/sitemap.xml\n` : ''}`);
fs.rmSync(path.join(root, 'dist-ssr'), { recursive: true, force: true });
console.log(`Pre-rendered ${Object.keys(META).length} pages for ${site || '(no site address)'}`);

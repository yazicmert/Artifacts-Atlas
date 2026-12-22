/**
 * Writes into site/sitemap.xml when each page was last changed, from Git. Run when the site is
 * published (pages.yml), so the dates are never kept by hand. Without the whole history a date
 * would be wrong, so then none is written.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'site', 'sitemap.xml');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

if (git('rev-parse', '--is-shallow-repository') === 'true') {
  console.log('Only part of the history is here; the sitemap stays without dates.');
} else {
  const xml = fs.readFileSync(file, 'utf8').replace(/<lastmod>[^<]*<\/lastmod>/g, '');
  const base = xml.match(/<loc>([^<]+)<\/loc>/)[1];
  const dated = xml.replace(/<loc>([^<]+)<\/loc>/g, (loc, url) => {
    const date = git('log', '-1', '--format=%cs', '--', `site/${url.slice(base.length)}index.html`);
    return date ? `${loc}<lastmod>${date}</lastmod>` : loc;
  });
  fs.writeFileSync(file, dated);
  console.log(dated);
}

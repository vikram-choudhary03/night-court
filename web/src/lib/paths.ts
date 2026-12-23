/**
 * Every link on the site is relative, so dist/ works from file://, from GitHub Pages under
 * /night-court/, and from a dated sub-folder alike.
 *
 * `rootFor(Astro.url)` is './' on index.html and '../' on case/<id>.html.
 */
export function rootFor(url: URL): string {
  const base = import.meta.env.BASE_URL;
  const path = url.pathname.startsWith(base)
    ? url.pathname.slice(base.length)
    : url.pathname.replace(/^\//, '');
  const depth = path.split('/').filter(Boolean).length - 1;
  return depth <= 0 ? './' : '../'.repeat(depth);
}

/** A site path ('precedents.html', 'case/x.html') as seen from the current page. */
export function rel(url: URL, path: string): string {
  return `${rootFor(url)}${path.replace(/^\.?\//, '')}`;
}

export interface PreviewFile {
  path: string;
  content: string;
}

function resolveRelative(ref: string, files: Record<string, string>): string | null {
  const clean = ref.split('?')[0].split('#')[0].trim();
  if (!clean) return null;
  if (/^(https?:)?\/\//i.test(clean) || /^(data|blob|mailto):/i.test(clean)) return null;
  let path = clean;
  while (path.startsWith('./')) path = path.slice(2);
  path = path.replace(/^\/+/, '');
  if (path.startsWith('../')) return null;
  return path in files ? path : null;
}

/**
 * Inline local CSS and JS files linked from index.html so the preview runs from a single
 * HTML document inside a sandboxed iframe (web) or WebView (native).
 */
export function composeLivePreview(files: PreviewFile[]): string | null {
  const map: Record<string, string> = {};
  for (const file of files) {
    if (file.path && !file.path.includes('..')) map[file.path] = file.content;
  }
  const raw = map['index.html'];
  if (raw === undefined) return null;

  let html = raw;

  const inlineCss = (match: string, href: string) => {
    const path = resolveRelative(href, map);
    if (!path) return match;
    const css = map[path].replace(/<\/style/gi, '<\\/style');
    return `<style data-source="${path}">${css}</style>`;
  };
  const inlineJs = (match: string, src: string) => {
    const path = resolveRelative(src, map);
    if (!path) return match;
    const js = map[path].replace(/<\/script/gi, '<\\/script');
    return `<script data-source="${path}">${js}</script>`;
  };

  html = html.replace(
    /<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi,
    inlineCss,
  );
  html = html.replace(
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']stylesheet["'][^>]*>/gi,
    inlineCss,
  );
  html = html.replace(
    /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    inlineJs,
  );
  return html;
}

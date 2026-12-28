export interface PreviewFile {
  path: string;
  content: string;
}

const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'">`;
const diagnostics = `<script>
(function(){
  let count=0;
  function report(message){
    if (++count>5) return;
    const box=document.createElement('pre');
    box.style.cssText='position:relative;z-index:2147483647;background:#271b25;color:#ffb6b6;padding:8px;white-space:pre-wrap;overflow-wrap:anywhere;font:13px monospace';
    box.textContent=String(message).slice(0,500);
    (document.body||document.documentElement).appendChild(box);
  }
  addEventListener('error',event=>report(event.message ? event.message+' (line '+event.lineno+')' : 'Unable to load '+event.target.tagName),true);
  addEventListener('unhandledrejection',event=>report(event.reason));
  const original=console.error.bind(console);
  console.error=(...args)=>{report(args.join(' '));original(...args)};
  addEventListener('click',e=>{if(e.target.closest?.('a[href]:not([href^="#"])')) e.preventDefault()},true);
})();
</script>`;

export function composeLivePreview(files: PreviewFile[]): string | null {
  const map = new Map(files.map(file=>[file.path,file.content]));
  const entry=map.has('index.html') ? 'index.html' : files.find(f=>/(^|\/)index\.html?$/i.test(f.path))?.path
    ?? files.find(f=>/\.html?$/i.test(f.path))?.path;
  if (!entry) return null;
  const raw=map.get(entry)!;
  if (/<script\b[^>]*\bsrc\s*=\s*["'][^"']+\.(jsx|tsx|ts|vue|svelte)["']/i.test(raw)) return null;
  function resolve(ref:string) {
    try {
      const target=new URL(ref,'https://project.local/'+entry);
      if (target.origin==='https://project.local') return map.get(decodeURIComponent(target.pathname.slice(1)));
    } catch { return undefined; }
  }
  const deferred:string[]=[];
  let html=raw.replace(/<link\b[^>]*>/gi,tag=>{
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) return tag;
    const href=tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    const code=href && resolve(href);
    return code===undefined ? tag : '<style>'+code.replace(/<\/style/gi,'<\\/style')+'</style>';
  }).replace(/<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script\s*>/gi,
    (tag,before,src,after)=>{
      const js=resolve(src);
      if (js===undefined) return tag;
      const attrs=before+' '+after;
      const module=/\btype\s*=\s*["']?module\b/i.test(attrs);
      const script=(module?'<script type="module">':'<script>')+js.replace(/<\/script/gi,'<\\/script')+'</script>';
      if (!module && /\bdefer\b/i.test(attrs)) {deferred.push(script);return '';}
      return script;
    });
  html=html.replace(/^\s*<!doctype[^>]*>/i,'')+deferred.join('');
  return '<!doctype html>'+policy+'<meta name="viewport" content="width=device-width,initial-scale=1">'+diagnostics+html;
}

export function isolatedPreview(html:string) {
  const encoded=html.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
  return '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}iframe{width:100%;height:100%;border:0;position:fixed}</style>'+
    '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="'+encoded+'"></iframe>';
}

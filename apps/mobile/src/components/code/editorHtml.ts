/**
 * Self-contained code editor page used inside an iframe (web) or WebView (native).
 * No external assets: a transparent textarea sits over a syntax-highlighted <pre>.
 */
export function buildEditorHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<title>ClandevAgent Code Editor</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; padding: 0; height: 100%; background: #101017; overflow: hidden; }
  body { font-family: "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace; display:flex; flex-direction:column; }
  #editor { display: flex; flex:1; min-height:0; width: 100%; overflow: hidden; background: #101017; }
  nav, #search:not([hidden]) {display:flex;align-items:center;gap:4px;padding:0 4px;background:#16161e;overflow-x:auto;flex:none}
  nav button, #search button, #search input {border:none;padding:6px;min-width:44px;min-height:44px;background:#16161e;color:#d7c6ff;font-size:13px}
  #search input {flex:1;min-width:68px;background:#20202b;color:#fff}
  button:disabled {opacity:.45}
  output {font-size:12px;color:#b49aff}
  #gutter { width: 40px; flex: 0 0 40px; overflow: hidden; background: #0d0d13; border-right: 1px solid #23232f; position: relative; }
  #gutter-inner { padding: 12px 8px 12px 0; text-align: right; color: #55556a; font-size: 11.5px; line-height: 19px; will-change: transform; user-select: none; }
  #gutter-inner .active { color: #b49aff; }
  #code-wrap { position: relative; flex: 1; overflow: hidden; }
  #highlight, #input {
    font-family: inherit;
    font-size: 12.5px;
    line-height: 19px;
    letter-spacing: 0;
    tab-size: 2;
    -moz-tab-size: 2;
    white-space: pre;
    padding: 12px 14px;
    margin: 0;
    border: 0;
    font-weight: 400;
  }
  #highlight {
    position: absolute;
    top: 0;
    left: 0;
    color: #ece8ff;
    pointer-events: none;
    min-width: 100%;
    width: max-content;
    will-change: transform;
    overflow: hidden;
  }
  #highlight code { font-family: inherit; }
  #input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    background: transparent;
    color: transparent;
    -webkit-text-fill-color: transparent;
    caret-color: #b49aff;
    resize: none;
    outline: none;
    overflow: auto;
    white-space: pre;
    overflow-wrap: normal;
  }
  #input::selection { background: rgba(139, 92, 246, 0.38); color: transparent; }
  #input::placeholder { color: #6d6a82; -webkit-text-fill-color: #6d6a82; }
  .tok-comment { color: #6b6882; font-style: italic; }
  .tok-string { color: #9be7c4; }
  .tok-number { color: #fbbf6b; }
  .tok-keyword { color: #b49aff; }
  .tok-function { color: #93c5fd; }
  .tok-tag { color: #f0abfc; }
  .tok-attr { color: #93c5fd; }
  .tok-property { color: #93c5fd; }
  .tok-heading { color: #b49aff; font-weight: 700; }
  .tok-bold { color: #ffffff; font-weight: 700; }
  .tok-selector { color: #fbbf6b; }
</style>
</head>
<body>
<nav>
  <button id="undo" aria-label="Undo">↶</button><button id="redo" aria-label="Redo">↷</button>
  <button id="indent" aria-label="Indent">Tab</button>
  <button id="find" aria-expanded="false">Find</button>
  <output id="result"></output>
</nav>
<div id="search" hidden>
  <input id="needle" placeholder="Find" aria-label="Find text">
  <input id="replacement" placeholder="Replace" aria-label="Replacement">
  <button id="next">Next</button><button id="replace">Replace</button>
</div>
<div id="editor">
  <div id="gutter"><div id="gutter-inner">1</div></div>
  <div id="code-wrap">
    <pre id="highlight" aria-hidden="true"><code id="highlight-code"></code></pre>
    <textarea id="input" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" placeholder="Start typing code…" aria-label="Code editor"></textarea>
  </div>
</div>
<script>
(function () {
  var input = document.getElementById('input');
  var codeEl = document.getElementById('highlight-code');
  var highlight = document.getElementById('highlight');
  var gutterInner = document.getElementById('gutter-inner');
  var language = 'text';
  var lastValue = '';
  var past = [], future = [];
  function el(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  var JS_KW = 'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|this|super|null|undefined|true|false|interface|type|enum|implements|public|private|protected|readonly|static|void|as|yield|delete';
  var PY_KW = 'def|class|return|if|elif|else|for|while|in|not|and|or|is|None|True|False|import|from|as|with|try|except|finally|raise|lambda|pass|break|continue|yield|async|await|global|nonlocal|assert|del|print|self';
  var SHELL_KW = 'if|then|else|elif|fi|for|while|do|done|case|esac|function|in|export|local|return|echo';

  function tokenDefs(lang) {
    var defs = [];
    if (lang === 'html') {
      defs.push(['comment', '<!--[\\\\s\\\\S]*?-->']);
      defs.push(['tag', '<!DOCTYPE[^>]*>|<\\\\/?[A-Za-z][A-Za-z0-9:-]*|\\\\/?>']);
      defs.push(['string', '"[^"]*"|\\'[^\\']*\\'']);
      defs.push(['attr', '[A-Za-z_:@-]+(?=\\\\s*=)']);
      return defs;
    }
    if (lang === 'css') {
      defs.push(['comment', '\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/']);
      defs.push(['string', '"[^"]*"|\\'[^\\']*\\'']);
      defs.push(['number', '#[0-9a-fA-F]{3,8}\\\\b|\\\\b-?\\\\d+(?:\\\\.\\\\d+)?(?:px|rem|em|vh|vw|%|s|ms|deg|fr)?\\\\b']);
      defs.push(['keyword', '@[a-zA-Z-]+|!important\\\\b']);
      defs.push(['property', '[a-zA-Z-]+(?=\\\\s*:)']);
      defs.push(['selector', '\\\\.[A-Za-z_-][\\\\w-]*|#[A-Za-z_][\\\\w-]*|::?[a-z-]+']);
      return defs;
    }
    if (lang === 'markdown') {
      defs.push(['heading', '^#{1,6}[^\\\\n]*']);
      defs.push(['comment', '^>[^\\\\n]*']);
      defs.push(['string', '\\x60[^\\x60\\\\n]+\\x60']);
      defs.push(['bold', '\\\\*\\\\*[^*\\\\n]+\\\\*\\\\*']);
      defs.push(['tag', '\\\\[[^\\\\]\\\\n]+\\\\]\\\\([^)]+\\\\)']);
      defs.push(['keyword', '^\\\\s*(?:[-*+]|\\\\d+\\\\.)\\\\s']);
      return defs;
    }
    if (lang === 'json') {
      defs.push(['attr', '"[^"\\\\n]*"(?=\\\\s*:)']);
      defs.push(['string', '"[^"\\\\n]*"']);
      defs.push(['number', '\\\\b-?\\\\d+(?:\\\\.\\\\d+)?(?:[eE][+-]?\\\\d+)?\\\\b']);
      defs.push(['keyword', '\\\\b(?:true|false|null)\\\\b']);
      return defs;
    }
    if (lang === 'python') {
      defs.push(['comment', '#[^\\\\n]*']);
      defs.push(['string', '"""[\\\\s\\\\S]*?"""|\\'\\'\\'[\\\\s\\\\S]*?\\'\\'\\'|"(?:\\\\\\\\.|[^"\\\\\\\\])*"|\\'(?:\\\\\\\\.|[^\\'\\\\\\\\])*\\'']);
      defs.push(['number', '\\\\b\\\\d+(?:\\\\.\\\\d+)?\\\\b']);
      defs.push(['keyword', '\\\\b(?:' + PY_KW + ')\\\\b']);
      defs.push(['function', '\\\\b[A-Za-z_][A-Za-z0-9_]*(?=\\\\()']);
      return defs;
    }
    if (lang === 'javascript' || lang === 'typescript') {
      defs.push(['comment', '\\\\/\\\\/[^\\\\n]*|\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/']);
      defs.push(['string', '\\x60(?:\\\\\\\\.|[^\\x60\\\\\\\\])*\\x60|"(?:\\\\\\\\.|[^"\\\\\\\\\\\\n])*"|\\'(?:\\\\\\\\.|[^\\'\\\\\\\\\\\\n])*\\'']);
      defs.push(['number', '\\\\b\\\\d+(?:\\\\.\\\\d+)?\\\\b']);
      defs.push(['keyword', '\\\\b(?:' + JS_KW + ')\\\\b']);
      defs.push(['function', '\\\\b[A-Za-z_$][A-Za-z0-9_$]*(?=\\\\()']);
      return defs;
    }
    if (lang === 'bash' || lang === 'yaml') {
      defs.push(['comment', '#[^\\\\n]*']);
      defs.push(['string', '"[^"\\\\n]*"|\\'[^\\'\\\\n]*\\'']);
      defs.push(['number', '\\\\b\\\\d+(?:\\\\.\\\\d+)?\\\\b']);
      defs.push(['keyword', '\\\\b(?:' + SHELL_KW + ')\\\\b']);
      return defs;
    }
    defs.push(['comment', '\\\\/\\\\/[^\\\\n]*|#[^\\\\n]*']);
    defs.push(['string', '"[^"\\\\n]*"|\\'[^\\'\\\\n]*\\'']);
    defs.push(['number', '\\\\b\\\\d+(?:\\\\.\\\\d+)?\\\\b']);
    defs.push(['keyword', '\\\\b(?:' + JS_KW + ')\\\\b']);
    return defs;
  }

  function compile(lang) {
    var defs = tokenDefs(lang);
    var parts = [];
    for (var i = 0; i < defs.length; i++) {
      parts.push('(?<' + defs[i][0] + '>' + defs[i][1] + ')');
    }
    try { return new RegExp(parts.join('|'), 'gm'); } catch (e) { return null; }
  }

  var regexCache = {};
  function highlightCode(raw) {
    if (raw.length > 80000) return esc(raw);
    if (!regexCache[language]) regexCache[language] = compile(language) || false;
    var re = regexCache[language];
    if (!re) return esc(raw) || ' ';
    re.lastIndex = 0;
    var out = '';
    var last = 0;
    var m;
    var guard = 0;
    while ((m = re.exec(raw)) !== null && guard < 200000) {
      guard++;
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (m.index > last) out += esc(raw.slice(last, m.index));
      var type = 'keyword';
      if (m.groups) {
        for (var name in m.groups) {
          if (m.groups[name] !== undefined) { type = name; break; }
        }
      }
      out += '<span class="tok-' + type + '">' + esc(m[0]) + '</span>';
      last = m.index + m[0].length;
    }
    out += esc(raw.slice(last));
    return out || ' ';
  }

  function syncScroll() {
    var top = input.scrollTop || 0;
    var left = input.scrollLeft || 0;
    highlight.style.transform = 'translate(' + (-left) + 'px,' + (-top) + 'px)';
    gutterInner.style.transform = 'translateY(' + (-top) + 'px)';
  }

  function render() {
    el('undo').disabled=!past.length;
    el('redo').disabled=!future.length;
    var value = input.value;
    codeEl.innerHTML = highlightCode(value) + '\\n';
    var lineCount = Math.max(1, value.split('\\n').length);
    var currentLine = value.slice(0, input.selectionStart || 0).split('\\n').length;
    var nums = '';
    for (var i = 1; i <= Math.min(10000,lineCount); i++) {
      nums += '<div' + (i === currentLine ? ' class="active"' : '') + '>' + i + '</div>';
    }
    gutterInner.innerHTML = nums;
    syncScroll();
  }

  function notifyChange(skipHistory) {
    if (input.value===lastValue) { render(); return; }
    if (skipHistory!==true) {
      past.push(lastValue);
      if (past.length > Math.min(80,Math.max(3,Math.floor(2000000/Math.max(1,input.value.length))))) past.shift();
      future=[];
    }
    lastValue=input.value;
    render();
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'change', value: input.value }));
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'clandev-editor-change', value: input.value }, '*');
    }
  }

  function setValue(value, lang) {
    if (typeof value !== 'string') value = '';
    if (lang) language = lang;
    if (value===input.value && value===lastValue) { render(); return; }
    past=[]; future=[];
    input.value = value;
    lastValue = value;
    regexCache = {};
    render();
  }

  function restore(from,to) {
    if(!from.length) return;
    to.push(input.value);
    input.value=from.pop();
    notifyChange(true);
    input.focus();
  }
  function insert(text) {
    input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');
    input.focus();
    notifyChange();
  }
  function indentLine(){
    var prefix=input.value.slice(0,input.selectionStart).split('\\n').pop();
    var spaces=prefix.match(/^[ \\t]*/)[0];
    insert('\\n'+spaces+(/[:{[(]\\s*$/.test(prefix)?'  ':''));
  }
  function find(){
    var q=el('needle').value;
    if (!q) return;
    var index=input.value.indexOf(q,input.selectionEnd);
    if(index<0) index=input.value.indexOf(q);
    el('result').textContent=index<0?'No match':(input.value.split(q).length-1)+' found';
    if(index<0) return;
    input.focus();
    input.setSelectionRange(index,index+q.length);
    input.scrollTop=Math.max(0,(input.value.slice(0,index).split('\\n').length-3)*19);
    render();
  }
  el('undo').onclick=function(){restore(past,future)};
  el('redo').onclick=function(){restore(future,past)};
  el('indent').onclick=function(){insert('  ')};
  el('find').onclick=function(){
    var search=el('search');
    search.hidden=!search.hidden;
    this.setAttribute('aria-expanded',String(!search.hidden));
    if(!search.hidden) el('needle').focus();
    else { el('result').textContent=''; input.focus(); }
  };
  el('next').onclick=find;
  el('needle').onkeydown=function(event){if(event.key==='Enter') find()};
  el('replace').onclick=function(){
    if(el('needle').value && input.value.slice(input.selectionStart,input.selectionEnd)===el('needle').value)
      insert(el('replacement').value);
    find();
  };
  input.addEventListener('input', notifyChange);
  input.addEventListener('beforeinput',function(e){
    if(e.inputType==='insertLineBreak' && e.cancelable && !e.isComposing){e.preventDefault();indentLine()}
  });
  input.addEventListener('scroll', syncScroll, { passive: true });
  input.addEventListener('click', render);
  input.addEventListener('keyup', function(e){if(e.key.startsWith('Arrow')) render()});
  input.addEventListener('keydown', function (e) {
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && ['z','y','f'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      if(e.key.toLowerCase()==='f') el('find').click();
      else if(e.shiftKey || e.key.toLowerCase()==='y') restore(future,past);
      else restore(past,future);
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      var start = input.selectionStart;
      var end = input.selectionEnd;
      var value = input.value;
      input.value = value.slice(0, start) + '  ' + value.slice(end);
      input.selectionStart = input.selectionEnd = start + 2;
      notifyChange();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      notifyChange();
    }
  });
  window.addEventListener('resize', render);
  function receive(event) {
    if (window.parent!==window && event.source!==window.parent) return;
    var data = event.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (e) { return; }
    }
    if (data && data.type === 'clandev-editor-set') {
      setValue(data.value, data.language);
    }
  }
  window.addEventListener('message',receive);
  document.addEventListener('message',receive);
  setValue('', 'text');
  if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ready' }));
  } else if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'clandev-editor-ready' }, '*');
  }
})();
</script>
</body>
</html>`;
}

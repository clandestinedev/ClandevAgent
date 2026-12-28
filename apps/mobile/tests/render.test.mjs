import assert from 'node:assert/strict';
import test from 'node:test';
import { tokensFor, safeLink, mathText } from '../src/components/markdown/parser.ts';
import { highlight } from '../src/components/markdown/highlight.ts';
import { composeLivePreview, isolatedPreview } from '../src/lib/preview.ts';
import { buildEditorHtml } from '../src/components/code/editorHtml.ts';
import { diffLines, diffStats } from '../src/lib/diff.ts';

test('Setext, ATX, thematic break, GFM nested tasks, tables, and inline formatting',()=>{
  const parsed=tokensFor('Title\n====\n\nSubtitle\n----\n\n### Three\n\n---\n\n> **bold _inner_**\n\n1. One\n   - [x] ~~done~~\n\n|a|b|\n|--|--|\n|1|2|');
  assert.deepEqual(parsed.filter(t=>t.type==='heading').map(t=>t.depth),[1,2,3]);
  assert.ok(parsed.some(t=>t.type==='hr'));
  const quote=parsed.find(t=>t.type==='blockquote').tokens[0].tokens[0];
  assert.equal(quote.type,'strong');
  assert.equal(quote.tokens.at(-1).type,'em');
  const child=parsed.find(t=>t.type==='list').items[0].tokens.at(-1).items[0];
  assert.equal(child.checked,true);
  assert.ok(JSON.stringify(child).includes('"type":"del"'));
  assert.equal(parsed.at(-1).rows[0][0].text,'1');
});

test('incomplete streamed fences, nested syntax and safe links',()=>{
  const source='Math $x^2$\n\n~~strike~~ [site](https://example.org)\n\n~~~js\nconst x = 1;\n';
  for(let i=0;i<=source.length;i++) assert.doesNotThrow(()=>tokensFor(source.slice(0,i)));
  assert.equal(tokensFor(source).at(-1).type,'code');
  assert.equal(tokensFor(source+'~~~').filter(t=>t.type==='code').length,1);
  assert.equal(mathText('x^2'),'x²');
  for(const href of ['javascript:alert(1)','data:text/html,hi','file:///x','https://a@b/','//example.org']) assert.equal(safeLink(href),null);
  assert.equal(safeLink('https://example.org'),'https://example.org/');
  const js='const x = "<script>";';
  const result=highlight(js,'js');
  assert.ok(result.some(t=>t.scope==='keyword'));
  assert.equal(result.map(t=>t.text).join(''),js);
  assert.equal(highlight(js,'unknown-language'),null);
});

test('preview resolves nested sources and keeps build-only projects out',()=>{
  const html=composeLivePreview([{path:'pages/index.html',content:'<link href="../style.css" rel="stylesheet"><script defer src="./app.js"></script><p>ok</p>'},
    {path:'style.css',content:'p{color:red}'},{path:'pages/app.js',content:'document.title="loaded";'}]);
  assert.match(html,/p\{color:red\}/);
  assert.ok(html.indexOf('<p>ok')<html.indexOf('document.title'));
  assert.ok(html.indexOf('default-src')<html.indexOf('<script>'));
  assert.match(isolatedPreview(html),/sandbox="allow-scripts"/);
  assert.equal(composeLivePreview([{path:'index.html',content:'<script src="main.tsx"></script>'}]),null);
  assert.doesNotThrow(()=>new Function(buildEditorHtml().split('<script>')[1].split('</script>')[0]));
  assert.deepEqual(diffStats(diffLines('a\nb\nc','a\nX\nc')),{added:1,removed:1});
});

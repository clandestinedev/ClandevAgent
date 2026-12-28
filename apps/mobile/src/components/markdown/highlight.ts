import hljs from 'highlight.js/lib/core';
import type { Emitter } from 'highlight.js';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import java from 'highlight.js/lib/languages/java';
import cpp from 'highlight.js/lib/languages/cpp';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';

const syntax = hljs.newInstance();
for (const [name,language] of Object.entries({javascript,typescript,python,xml,css,json,bash,sql,java,cpp,go,rust})) {
  syntax.registerLanguage(name,language);
}

class TextEmitter implements Emitter {
  spans: {text:string;scope?:string}[] = [];
  scopes:string[] = [];
  startScope(scope:string) { this.scopes.push(scope); }
  endScope() { this.scopes.pop(); }
  openNode(scope:string) { this.startScope(scope); }
  closeNode() { this.endScope(); }
  addText(text:string) {
    const scope=this.scopes.at(-1)?.split('.')[0];
    const last=this.spans.at(-1);
    if (last && last.scope===scope) last.text+=text;
    else this.spans.push({text,scope});
  }
  __addSublanguage(child:TextEmitter) { this.spans.push(...child.spans); }
  finalize() { this.scopes=[]; }
  toHTML() { return ''; }
}
syntax.configure({__emitter:TextEmitter});

export function highlight(code:string,language:string) {
  if (code.length>24000 || !syntax.getLanguage(language)) return null;
  const result=syntax.highlight(code,{language,ignoreIllegals:true});
  const spans=(result._emitter as TextEmitter).spans;
  return spans.length<=2000 && spans.map(s=>s.text).join('')===code ? spans : null;
}

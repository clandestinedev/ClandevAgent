import { Marked, type Token } from 'marked';

const markdown = new Marked({ gfm: true, breaks: false, pedantic: false });
markdown.use({ extensions: [{
  name: 'math',
  level: 'inline',
  start: source => source.indexOf('$'),
  tokenizer(source) {
    const m = /^([$]{1,2})(?![\s$])([^$\n]+?)\1(?!\d)/.exec(source);
    if (m) return {type:'math',raw:m[0],text:m[2]};
  },
}] });

export function tokensFor(content: string): Token[] {
  try {
    return markdown.lexer(content);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return [{type:'text',raw:content,text:content}];
  }
}

export function safeLink(href: string) {
  if (!/^https?:\/\//i.test(href) || /[\x00-\x20\\]/.test(href)) return null;
  try {
    const url = new URL(href);
    return url.username || url.password ? null : url.href;
  } catch { return null; }
}

const symbols: Record<string,string> = {
  times:'×', cdot:'·', div:'÷', leq:'≤', geq:'≥', neq:'≠', pm:'±', infty:'∞', pi:'π', theta:'θ',
  alpha:'α', beta:'β', gamma:'γ', delta:'δ', lambda:'λ', sum:'∑', int:'∫', approx:'≈', rightarrow:'→',
};
export function mathText(value: string) {
  return value.replace(/\\(\w+)/g,(raw,name:string)=>Object.hasOwn(symbols,name) ? symbols[name] : raw)
    .replace(/\\sqrt\{([^{}]+)\}/g,'√($1)')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g,'($1)⁄($2)')
    .replace(/\^\{?(\d+)\}?/g,(_,n:string)=>[...n].map(d=>'⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(d)]).join(''));
}

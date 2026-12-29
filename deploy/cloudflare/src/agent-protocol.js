import { fail, field } from './common.js';
import { checkTree, projectPath, sensitive } from './projects.js';

const invalid = () => fail(502, 'agent_protocol_error');

function checkedPath(raw) {
  const path = projectPath(raw);
  if (sensitive(path, '')) fail(400, 'invalid_path');
  return path;
}

export function parsePlan(reply, key, files) {
  const text = reply.trim().replace(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i, '$1');
  const parsed = JSON.parse(text);
  const result = Array.isArray(parsed) && parsed.length ? {[key]:parsed} : parsed;
  const items = result?.[key];
  if (!Array.isArray(items) || items.length > 6) invalid();
  const summary = key === 'changes' ? 'explanation' : 'summary';
  if (Object.keys(result).some(keyName=>keyName !== key && keyName !== summary)) invalid();
  const explanation = field(result[summary] ?? '', 6000, !items.length);
  const paths = new Set();
  const claim = path => {
    if (paths.has(path)) invalid();
    paths.add(path);
  };
  const allowed = {create:['content','instruction'],update:['content','instruction'],delete:[],patch:['find','replace'],rename:['to']};
  const operations = items.map(item => {
    if (!item || typeof item.action !== 'string') invalid();
    const path = checkedPath(item.path);
    claim(path);
    const action = item.action;
    if (!Object.hasOwn(allowed,action) ||
        Object.keys(item).some(keyName=>!['action','path',...allowed[action]].includes(keyName))) invalid();
    if (files.has(path) && sensitive(path,files.get(path))) fail(400,'invalid_path');
    if (action === 'delete') {
      if (!files.has(path)) invalid();
      return {action, path};
    }
    if (key === 'operations' && action === 'rename') {
      const to = checkedPath(item.to);
      claim(to);
      if (files.has(to) || to.startsWith(path + '/')) invalid();
      const entries = [...files.keys()].filter(p => p === path || p.startsWith(path + '/'));
      if (!entries.length || entries.length > 50) invalid();
      const moves = entries.map(from => {
        const target = checkedPath(to + from.slice(path.length));
        if (files.has(target) || sensitive(from, files.get(from))) invalid();
        if (from !== path) { claim(from); claim(target); }
        return {from, target};
      });
      return {action, path, moves};
    }
    if (key === 'operations' && action === 'patch') {
      const source = files.get(path);
      const {find, replace} = item;
      if (!source || typeof find !== 'string' || !find || typeof replace !== 'string' ||
          !source.includes(find) || source.indexOf(find) !== source.lastIndexOf(find)) invalid();
      const content = source.replace(find, () => replace);
      if (content.length > 500000 || content.includes('\0')) invalid();
      return {action, path, content};
    }
    if (!['create', 'update'].includes(action)) invalid();
    if (action === 'update' && !files.has(path)) invalid();
    if (action === 'create' && files.has(path)) invalid();
    if (key === 'changes' || item.content !== undefined) {
      if (typeof item.content !== 'string' || item.content.length > 500000 || item.content.includes('\0') || !item.content.trim()) invalid();
      return {path, action, content:item.content};
    }
    if ((files.get(path)?.length || 0) > 24000) invalid();
    return {path, action, instruction:field(item.instruction ?? '', 2000, false)};
  });
  const finalPaths = new Set(files.keys());
  for (const op of operations) {
    if (op.action === 'delete') finalPaths.delete(op.path);
    else if (op.action === 'rename') {
      for (const {from,target} of op.moves) {
        finalPaths.delete(from);
        finalPaths.add(target);
      }
    } else finalPaths.add(op.path);
  }
  checkTree(finalPaths);
  return {[summary]:explanation, [key]:operations};
}

export function applyLocal(files, op) {
  if (op.action === 'delete') files.delete(op.path);
  else if (op.action === 'rename') {
    for (const {from, target} of op.moves) {
      files.set(target, files.get(from));
      files.delete(from);
    }
  } else files.set(op.path, op.content);
}

export function focusFiles(prompt, files) {
  const words = [...new Set(prompt.toLowerCase().match(/[\w.-]{4,}/g) || [])].slice(0, 10);
  return [...files.keys()].map(path => {
    const name = path.toLowerCase();
    const source = files.get(path).slice(0, 24000).toLowerCase();
    const score = words.reduce((sum, word) => sum + (name.includes(word) ? 3 : source.includes(word) ? 1 : 0), 0);
    return {path, score};
  }).sort((a,b) => b.score - a.score).map(item => item.path);
}

import {unzipSync,strFromU8} from 'fflate/browser';
import {XMLParser} from 'fast-xml-parser';
import {extractText} from 'unpdf';
import {digest,empty,fail,field,json,mac} from './common.js';
import {extractSource,sourceMime} from './document-source.js';

export const mime={
  pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',csv:'text/csv',txt:'text/plain',md:'text/markdown',
  jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',
};
const limit=20*1024*1024;
const chunk=1024*1024;
function priorUpload(store,id,checksum,name,kind) {
  const receipt=id && store.get('upload_receipt',id,false);
  if (!receipt) return null;
  if (receipt.checksum !== checksum || receipt.name !== name || receipt.kind !== kind) fail(409,'upload_conflict');
  return store.get('file',receipt.file_id);
}
export function saveFile(store,bytes,name,mime_type,kind,text='',uploadId,extraction) {
  if (bytes.length>limit) fail(413,'file_too_large');
  if (!bytes.length) fail(400,'empty_file');
  const checksum = uploadId ? digest(bytes) : undefined;
  return store.atomic(()=>{
    const existing=priorUpload(store,uploadId,checksum,name,kind);
    if (existing) return existing;
    const file=store.put('file',{original_name:name,mime_type,kind,size_bytes:bytes.length,
      text:text.slice(0,120000),upload_id:uploadId,...(extraction && {
        document:extraction.document,document_chunks:extraction.chunks,
      })});
    if (uploadId) store.put('upload_receipt',{id:uploadId,file_id:file.id,checksum,name,kind});
    for (let i=0;i<bytes.length;i+=chunk) {
      store.sql.exec('INSERT INTO chunks VALUES(?,?,?)',file.id,i/chunk,bytes.subarray(i,i+chunk));
    }
    return file;
  });
}
export function readFile(store,file) {
  const bytes=new Uint8Array(file.size_bytes);
  for (const {part,data} of store.sql.exec('SELECT part,data FROM chunks WHERE id=?',file.id)) {
    bytes.set(new Uint8Array(data),part*chunk);
  }
  return bytes;
}
export function publicFile(c,{text,updated_at,upload_id,document_chunks,...file}) {
  const until=String(Date.now()+3600000);
  const token=[c.user.id,until,mac(c.env,'file',c.user.id,file.id,until)].join('.');
  return {...file,content_url:'/api/v1/files/'+file.id+'/content?token='+token};
}
export function openOffice(bytes,all=false) {
  let size=0,count=0;
  return unzipSync(bytes,{filter:entry=>{
    if (++count>2000 || (size+=entry.originalSize)>32*1024*1024 || entry.name.includes('..') ||
        entry.name.startsWith('/') || entry.name.includes('\\')) fail(400,'invalid_file');
    return all || /^(word\/document|xl\/sharedStrings|xl\/worksheets\/sheet\d+)\.xml$/.test(entry.name);
  }});
}
export const paragraphs=/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
export const spans=/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;
function unescape(text) {
  return text.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&apos;',"'").replaceAll('&amp;','&');
}
export function wordText(paragraph) {
  return unescape(Array.from(paragraph.matchAll(spans),m=>m[1]).join('')).trim();
}
function sheetText(parts) {
  const parser=new XMLParser({ignoreAttributes:false,processEntities:false,parseTagValue:false,
    isArray:name=>['si','row','c'].includes(name)});
  const parse=part=>{
    const text=strFromU8(part);
    if (text.includes('<!')) fail(400,'invalid_file');
    return parser.parse(text);
  };
  const strings=parts['xl/sharedStrings.xml'] ? parse(parts['xl/sharedStrings.xml']).sst.si.map(item=>item.t ?? '') : [];
  const lines=[];
  for (const [path,bytes] of Object.entries(parts)) {
    if (!path.startsWith('xl/worksheets/')) continue;
    for (const row of parse(bytes).worksheet.sheetData?.row || []) {
      lines.push((row.c || []).map(cell=>cell['@_t']==='s'?strings[Number(cell.v)]:(cell.is?.t ?? cell.v)).join('\t'));
    }
  }
  return unescape(lines.join('\n'));
}
async function extract(bytes,ext) {
  if (ext==='pdf') return (await extractText(bytes.slice(),{mergePages:true})).text;
  if (ext==='docx') return (strFromU8(openOffice(bytes)['word/document.xml']).match(paragraphs)||[]).map(wordText).join('\n');
  if (ext==='xlsx') return sheetText(openOffice(bytes));
  return new TextDecoder().decode(bytes);
}
export async function upload(c,file,kind,uploadId,originalName) {
  if (!['attachment','drop_source','template'].includes(kind)) fail(400,'invalid_file');
  if (!(file instanceof File)) fail(400,kind==='drop_source'?'file_part_missing':'invalid_file');
  if (uploadId && !/^[a-zA-Z0-9-]{16,96}$/.test(uploadId)) fail(400,'validation_error');
  const name=field(kind==='drop_source' ? originalName ?? file.name : file.name,240).replace(/[\\/\x00-\x1f\x7f]/g,'_');
  const ext=name.includes('.') ? name.split('.').pop().toLowerCase() :
    Object.keys(sourceMime).find(key=>sourceMime[key]===file.type) || '';
  if (kind==='drop_source' ? !Object.hasOwn(sourceMime,ext) :
    !Object.hasOwn(mime,ext) || (kind!=='attachment' && mime[ext].startsWith('image/'))) fail(400,'unsupported_file_type');
  if (file.size>limit) fail(413,'file_too_large');
  if (!file.size) fail(400,'empty_file');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if (kind==='drop_source') {
    const existing=uploadId && priorUpload(c.store,uploadId,digest(bytes),name,kind);
    if (existing) return existing;
    if (c.documentSignal?.aborted) fail(499,'aborted');
    c.documentStage?.('extract');
    const extraction=await extractSource(bytes,ext,file.type);
    if (c.documentSignal?.aborted) fail(499,'aborted');
    c.documentStage?.('store');
    return saveFile(c.store,bytes,name,sourceMime[ext],kind,
      extraction.chunks.map(chunk=>chunk.text).join('\n'),uploadId,extraction);
  }
  let text='';
  if (mime[ext].startsWith('image/')) {
    const head=String.fromCharCode(...bytes.slice(0,12));
    const valid = {
      'image/jpeg':head.startsWith('\xff\xd8\xff'),
      'image/png':head.startsWith('\x89PNG\r\n\x1a\n'),
      'image/gif':/^GIF8[79]a/.test(head),
      'image/webp':head.startsWith('RIFF') && head.endsWith('WEBP'),
    };
    if (!valid[mime[ext]] || file.size<16) fail(400,'invalid_file');
  }
  if (!mime[ext].startsWith('image/')) {
    try { text=await extract(bytes,ext); } catch { fail(400,'invalid_file'); }
  }
  return saveFile(c.store,bytes,name,mime[ext],kind,text,uploadId);
}
export async function files(c,id,action,data) {
  const {store,method}=c;
  if (!id && method==='POST') return json(publicFile(c,await upload(c,data.file,c.url.searchParams.get('kind')||'attachment',
    c.url.searchParams.get('upload_id'),data.original_name)),201);
  if (id==='drop-source-policy' && !action && method==='GET') return json({idempotent:true});
  if (!id) fail(404,'not_found');
  const file=store.get('file',id);
  if (method==='GET' && action==='content') {
    return new Response(readFile(store,file),{headers:{
      'Content-Type':file.mime_type,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.original_name),
      'Content-Security-Policy':"default-src 'none'; sandbox",
    }});
  }
  if (method==='GET') return json(publicFile(c,file));
  if (method==='DELETE') {
    if (store.sql.exec("SELECT 1 FROM records r, json_each(r.data,'$.attachments') a WHERE r.kind='message' AND a.value=? LIMIT 1",id).toArray().length) fail(409,'file_in_use');
    if (store.sql.exec("SELECT 1 FROM records WHERE kind IN ('template','dropdoc') AND (json_extract(data,'$.file_id')=? OR json_extract(data,'$.source_id')=?) LIMIT 1",id,id).toArray().length) fail(409,'file_in_use');
    store.atomic(()=>{
      store.del('file',id);
      if (file.upload_id) store.del('upload_receipt',file.upload_id);
      store.sql.exec('DELETE FROM chunks WHERE id=?',id);
    });
    return empty();
  }
  fail(404,'not_found');
}

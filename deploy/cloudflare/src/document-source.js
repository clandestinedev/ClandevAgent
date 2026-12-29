import { unzipSync } from 'fflate/browser';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import { ApiError, fail } from './common.js';

export const sourceMime = {
  pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt:'text/plain', md:'text/markdown', markdown:'text/markdown', csv:'text/csv',
  json:'application/json', xml:'application/xml', html:'text/html', htm:'text/html',
  js:'text/javascript', jsx:'text/plain', mjs:'text/javascript', cjs:'text/javascript',
  ts:'text/plain', tsx:'text/plain', py:'text/plain', java:'text/plain', kt:'text/plain', swift:'text/plain',
  c:'text/plain', h:'text/plain', cpp:'text/plain', hpp:'text/plain', cs:'text/plain', go:'text/plain',
  rs:'text/plain', rb:'text/plain', php:'text/plain', sh:'text/plain', sql:'text/plain', css:'text/css',
  yaml:'text/plain', yml:'text/plain', toml:'text/plain',
};

const officeTypes = { docx:'word/document.xml', xlsx:'xl/workbook.xml', pptx:'ppt/presentation.xml' };
const maxChars = 240000;
const maxPdfPages = 200;
const chunkSize = 1800;
const maxCellColumn = 1024;
const xmlOptions = {ignoreAttributes:false, removeNSPrefix:true, processEntities:false, parseTagValue:false,
  trimValues:false, isArray:name=>['Relationship','sheet','sldId','si','row','c'].includes(name)};
const xmlParser = new XMLParser(xmlOptions);
const orderedParser = new XMLParser({...xmlOptions,preserveOrder:true});

function corrupt() { fail(422,'document_corrupt'); }
function bounded() { fail(413,'document_processing_limit'); }
function decode(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const text = new TextDecoder(encoding,{fatal:true}).decode(bytes);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) fail(415,'invalid_mime_type');
    return text;
  } catch { fail(415,'invalid_mime_type'); }
}

function parseXml(bytes, ordered=false) {
  if (!bytes) corrupt();
  const text = decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) corrupt();
  return (ordered ? orderedParser : xmlParser).parse(text);
}

function entities(value) {
  return String(value ?? '').replace(/&(#x[\da-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (whole,code)=>{
    if (code[0] !== '#') return {lt:'<',gt:'>',quot:'"',apos:"'",amp:'&'}[code] ?? whole;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2),16) : Number(code.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : whole;
  });
}

function nodeValue(value) { return entities(value?.['#text'] ?? value); }

function acceptMime(ext,type) {
  const hint = type?.split(';')[0].trim().toLowerCase();
  if (!hint || ['application/octet-stream','application/zip','application/x-zip-compressed'].includes(hint) ||
      hint === sourceMime[ext]) return;
  if (!officeTypes[ext] && ext !== 'pdf' && (hint.startsWith('text/') ||
      ['application/json','application/xml','application/javascript','application/x-yaml'].includes(hint))) return;
  fail(415,'invalid_mime_type');
}

function office(bytes,ext) {
  const head = bytes.subarray(0,8);
  if (head[0]===0xd0 && head[1]===0xcf && head[2]===0x11 && head[3]===0xe0) fail(422,'document_encrypted');
  if (head[0]!==0x50 || head[1]!==0x4b || head[2]!==3 || head[3]!==4) fail(415,'invalid_mime_type');
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let end = bytes.length-22;
  const start = Math.max(0,end-65535);
  while (end >= start && (view.getUint32(end,true)!==0x06054b50 || end+22+view.getUint16(end+20,true)!==bytes.length)) end--;
  if (end < start) corrupt();
  const count = view.getUint16(end+10,true);
  const central = view.getUint32(end+16,true);
  const centralSize = view.getUint32(end+12,true);
  if (view.getUint16(end+4,true) || view.getUint16(end+6,true) || view.getUint16(end+8,true)!==count ||
      central+centralSize!==end) corrupt();
  if (count>2000) bounded();
  const utf8 = new TextDecoder('utf-8',{fatal:true});
  const names = new Set();
  let offset=central, total=0;
  const select = new Set();
  for (let i=0;i<count;i++) {
    if (offset+46>end || view.getUint32(offset,true)!==0x02014b50) corrupt();
    const flags=view.getUint16(offset+8,true), method=view.getUint16(offset+10,true);
    const compressed=view.getUint32(offset+20,true), size=view.getUint32(offset+24,true);
    const nameLen=view.getUint16(offset+28,true), extra=view.getUint16(offset+30,true);
    const comment=view.getUint16(offset+32,true), local=view.getUint32(offset+42,true);
    const next=offset+46+nameLen+extra+comment;
    if (next>end || local+30>central || view.getUint32(local,true)!==0x04034b50) corrupt();
    const name=utf8.decode(bytes.subarray(offset+46,offset+46+nameLen));
    if (!name || /[\\:\x00-\x1f]/.test(name) || name.startsWith('/') ||
        name.split('/').some(part=>part==='..' || part==='.') || names.has(name)) corrupt();
    names.add(name);
    if (flags & 1) fail(422,'document_encrypted');
    if (![0,8].includes(method) || (method===0 && compressed!==size)) corrupt();
    const localNameSize=view.getUint16(local+26,true);
    const dataStart=local+30+localNameSize+view.getUint16(local+28,true);
    if (dataStart+compressed>central || view.getUint16(local+8,true)!==method ||
        utf8.decode(bytes.subarray(local+30,local+30+localNameSize))!==name) corrupt();
    total+=size;
    if (total>32*1024*1024) bounded();
    if (/(?:^|\/)(?:vbaProject\.bin|activeX\/|embeddings\/)/i.test(name)) fail(415,'unsupported_file_type');
    if (name==='[Content_Types].xml' || name===officeTypes[ext] ||
        ext==='xlsx' && (/^xl\/(?:sharedStrings|worksheets\/[^/]+)\.xml$/.test(name) || name==='xl/_rels/workbook.xml.rels') ||
        ext==='pptx' && (/^ppt\/slides\/[^/]+\.xml$/.test(name) || name==='ppt/_rels/presentation.xml.rels')) {
      if (size>6*1024*1024) bounded();
      select.add(name);
    }
    offset=next;
  }
  if (offset!==end || !select.has('[Content_Types].xml')) corrupt();
  if (!select.has(officeTypes[ext])) fail(415,'invalid_mime_type');
  let parts;
  try { parts=unzipSync(bytes,{filter:entry=>select.has(entry.name)}); }
  catch (error) { if (error instanceof RangeError) bounded(); corrupt(); }
  parseXml(parts['[Content_Types].xml']);
  return {parts,hasImages:Array.from(names).some(name=>/^(?:word|xl|ppt)\/media\//.test(name))};
}

function orderedText(children,tag='t') {
  const text=[];
  for (const node of children || []) {
    for (const [name,value] of Object.entries(node)) {
      if (name===tag) text.push(entities(value.map(item=>item['#text'] ?? '').join('')));
      else if (name==='tab') text.push('\t');
      else if (name==='br') text.push('\n');
      else if (Array.isArray(value)) text.push(orderedText(value,tag));
    }
  }
  return text.join('');
}

function wordSections(parts,add) {
  const doc=parseXml(parts['word/document.xml'],true).find(node=>node.document)?.document;
  const body=doc?.find(node=>node.body)?.body;
  if (!body) corrupt();
  let paragraph=0,table=0,heading='';
  for (const node of body) {
    if (node.p) {
      const text=orderedText(node.p);
      const style=node.p.find(part=>part.pPr)?.pPr.find(part=>part.pStyle)?.[':@']?.['@_val'];
      if (typeof style==='string' && /^(heading|title)/i.test(style)) heading=text.slice(0,90).trim();
      add(heading ? `Paragraph ${++paragraph} · ${heading}` : `Paragraph ${++paragraph}`,text);
    }
    if (node.tbl) {
      table++;
      let row=0;
      for (const item of node.tbl) if (item.tr) {
        add(`Table ${table} row ${++row}`,item.tr.filter(cell=>cell.tc).map(cell=>orderedText(cell.tc)).join(' | '));
      }
    }
  }
}

function relationshipMap(parts,path,folder,fileFolder) {
  const relationships=parseXml(parts[path]).Relationships?.Relationship || [];
  return new Map(relationships.filter(rel=>rel['@_TargetMode']!=='External').map(rel=>{
    const target=rel['@_Target'];
    if (typeof target!=='string') corrupt();
    const name=target.startsWith('/') ? target.slice(1) : folder+'/'+target;
    if (name.includes('..') || name.includes('\\')) corrupt();
    return [rel['@_Id'],name.startsWith(fileFolder+'/') ? name : null];
  }));
}

function richText(value) {
  if (!value) return '';
  const direct=value.t===undefined ? '' : nodeValue(value.t);
  return direct || [value.r].flat().filter(Boolean).map(run=>nodeValue(run.t)).join('');
}

function columnIndex(label) {
  const letters=/^[A-Z]+/.exec(label || '')?.[0] || '';
  return Array.from(letters).reduce((n,letter)=>n*26+letter.charCodeAt(0)-64,0);
}

function sheetSections(parts,add) {
  const workbook = parseXml(parts['xl/workbook.xml']).workbook;
  if (!workbook?.sheets) corrupt();
  const rels=relationshipMap(parts,'xl/_rels/workbook.xml.rels','xl','xl/worksheets');
  const strings=parts['xl/sharedStrings.xml'] ?
    (parseXml(parts['xl/sharedStrings.xml']).sst?.si || []).map(richText) : [];
  const sheets=workbook.sheets.sheet || [];
  if (sheets.length>160) bounded();
  for (const sheet of sheets) {
    const name=entities(sheet['@_name']);
    const path=rels.get(sheet['@_id']);
    const worksheet=path && parseXml(parts[path]).worksheet;
    if (!worksheet) corrupt();
    for (const [index,row] of (worksheet.sheetData?.row || []).entries()) {
      const cells=(row.c || []).map(cell=>{
        const column=columnIndex(cell['@_r']);
        if (column>maxCellColumn) bounded();
        const type=cell['@_t'];
        const value=type==='s' ? strings[Number(cell.v)] : type==='inlineStr' ? richText(cell.is) :
          type==='b' ? (cell.v==='1'?'TRUE':'FALSE') : nodeValue(cell.v);
        if (type==='s' && value===undefined) corrupt();
        return value ? `${cell['@_r'] || ''}=${value}` : '';
      }).filter(Boolean);
      add(`Sheet ${name}, row ${row['@_r'] || index+1}`,cells.join(' | '));
    }
  }
  return sheets.length;
}

function slideSections(parts,add) {
  const presentation=parseXml(parts['ppt/presentation.xml']).presentation;
  if (!presentation) corrupt();
  const slides=presentation.sldIdLst?.sldId || [];
  if (slides.length>200) bounded();
  // Preserve the relationship attribute where a slide also has a numeric unqualified id.
  const qualified = new XMLParser({...xmlOptions,removeNSPrefix:false}).parse(decode(parts['ppt/presentation.xml']));
  const orderedSlides=Object.entries(qualified).find(([key])=>/(^|:)presentation$/.test(key))?.[1];
  const list=Object.entries(orderedSlides || {}).find(([key])=>/(^|:)sldIdLst$/.test(key))?.[1];
  const entries=Object.entries(list || {}).find(([key])=>/(^|:)sldId$/.test(key))?.[1];
  const orderedIds=[entries].flat().filter(Boolean);
  const rels=relationshipMap(parts,'ppt/_rels/presentation.xml.rels','ppt','ppt/slides');
  for (const [index,slide] of orderedIds.entries()) {
    const id=Object.entries(slide).find(([key])=>/^@_[^:]+:id$/.test(key))?.[1];
    const path=rels.get(id);
    if (!path) corrupt();
    const parsed=parseXml(parts[path],true);
    const nodes=parsed.find(node=>node.sld)?.sld;
    if (!nodes) corrupt();
    const lines=[];
    const walk=items=>{
      for (const item of items) for (const [key,value] of Object.entries(item)) {
        if (!Array.isArray(value)) continue;
        if (key==='p') lines.push(orderedText(value));
        else walk(value);
      }
    };
    walk(nodes);
    add(`Slide ${index+1}`,lines.filter(Boolean).join('\n'));
  }
  return slides.length;
}

async function pdfSections(bytes,add) {
  if (new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-') fail(415,'invalid_mime_type');
  let pdf, emptyPages=0, hasImages=false;
  try {
    pdf=await getDocumentProxy(bytes.slice(),{stopAtErrors:true,isEvalSupported:false,useSystemFonts:true,verbosity:0,
      maxImageSize:16*1024*1024});
    if (pdf.numPages>maxPdfPages) bounded();
    for (let i=1;i<=pdf.numPages;i++) {
      const page=await pdf.getPage(i);
      if (page.view.some(n=>!Number.isFinite(n))) corrupt();
      const {items}=await page.getTextContent();
      const text=items.map(item=>item.str===undefined?'':item.str+(item.hasEOL?'\n':'')).join('').trim();
      if (!text) {
        emptyPages++;
        const {OPS}=await getResolvedPDFJS();
        const {fnArray}=await page.getOperatorList();
        hasImages ||= fnArray.some(op=>op===OPS.paintImageXObject || op===OPS.paintInlineImageXObject ||
          op===OPS.paintImageMaskXObject || op===OPS.paintInlineImageXObjectGroup || op===OPS.paintImageXObjectRepeat);
      }
      add(`Page ${i}`,text);
      page.cleanup();
    }
    return {page_count:pdf.numPages,empty_pages:emptyPages,has_images:hasImages};
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name==='PasswordException') fail(422,'document_encrypted');
    corrupt();
  } finally { await pdf?.loadingTask.destroy(); }
}

function csvSections(text,add) {
  let row=1,cell='',cells=[],quoted=false,closed=false;
  for (let i=0;i<text.length;i++) {
    const char=text[i];
    if (quoted) {
      if (char==='"' && text[i+1]==='"') { cell+='"'; i++; }
      else if (char==='"') { quoted=false; closed=true; }
      else cell+=char;
      continue;
    }
    if (char===',' || char==='\n' || char==='\r') {
      cells.push(cell); cell=''; closed=false;
      if (char!==',') {
        add(`CSV record ${row++}`,cells.join(' | '));
        cells=[];
        if (char==='\r' && text[i+1]==='\n') i++;
      }
    } else if (char==='"' && !cell && !closed) quoted=true;
    else if (closed || char==='"') corrupt();
    else cell+=char;
    if (cells.length>maxCellColumn || cell.length>maxChars) bounded();
  }
  if (quoted) corrupt();
  add(`CSV record ${row}`,[...cells,cell].join(' | '));
}

async function htmlText(text) {
  const parts=[];
  let suppressed=0;
  const separators='h1,h2,h3,h4,h5,h6,p,tr,li,br,pre,section,div';
  const rewriter=new HTMLRewriter()
    .on('script,style,template,head',{element(element) {
      suppressed++; element.onEndTag(()=>{suppressed--;});
    }})
    .on(separators,{element(element) {
      parts.push('\n'); element.onEndTag(()=>parts.push('\n'));
    }})
    .on('td,th',{element(element) { element.onEndTag(()=>parts.push(' | ')); }})
    .onDocument({text(chunk) { if (!suppressed) parts.push(chunk.text); }});
  await rewriter.transform(new Response(text,{headers:{'Content-Type':'text/html; charset=utf-8'}})).body.pipeTo(
    new WritableStream({write() {}}));
  return entities(parts.join(''));
}

export async function extractSource(bytes,ext,type) {
  acceptMime(ext,type);
  const chunks=[];
  let length=0;
  const add=(reference,value)=>{
    let text=value.trim();
    if (!text.replace(/[|\s]/g,'')) return;
    length+=text.length;
    if (length>maxChars) bounded();
    while (text.length) {
      const candidate=text.slice(0,chunkSize);
      const boundary=Math.max(candidate.lastIndexOf('\n'),candidate.lastIndexOf(' '));
      const end=text.length>chunkSize && boundary>chunkSize/2 ? boundary : candidate.length;
      chunks.push({reference,text:text.slice(0,end)});
      if (chunks.length>6000) bounded();
      text=text.slice(end).trimStart();
    }
  };
  let details={};
  try {
    if (ext==='pdf') details=await pdfSections(bytes,add);
    else if (officeTypes[ext]) {
      const {parts,hasImages}=office(bytes,ext);
      details.has_images=hasImages;
      if (ext==='docx') wordSections(parts,add);
      else if (ext==='xlsx') details.sheet_count=sheetSections(parts,add);
      else details.slide_count=slideSections(parts,add);
    } else {
      if (bytes.length>maxChars*4) bounded();
      let text=decode(bytes);
      if (ext==='csv') csvSections(text,add);
      else {
        if (ext==='json') {
          try { JSON.parse(text); } catch { corrupt(); }
        }
        if (ext==='xml') parseXml(bytes);
        if (ext==='html' || ext==='htm') text=await htmlText(text);
        // Group plain text by line range for stable references across questions.
        let batch=[], size=0,start=1;
        for (const [i,line] of text.split(/\r\n|\r|\n/).entries()) {
          if (batch.length && size+line.length>chunkSize) {
            add(`Lines ${start}–${i}`,batch.join('\n'));
            batch=[]; size=0; start=i+1;
          }
          batch.push(line); size+=line.length+1;
        }
        if (batch.length) add(`Lines ${start}–${start+batch.length-1}`,batch.join('\n'));
      }
    }
    if (!chunks.length) fail(422,details.has_images?'ocr_unavailable':'empty_source_text');
    return {chunks,document:{format:ext,chunk_count:chunks.length,extracted_chars:length,...details}};
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof RangeError) fail(413,'document_processing_limit');
    throw new ApiError(422,'document_parser_failed',{parser:ext,exception:error?.name==='Error'?'Error':'ParserError'});
  }
}

export function documentContext(file,query,capability) {
  const chunks=file.document_chunks || [{reference:'Document',text:file.text || ''}];
  const words=new Set(query.toLowerCase().match(/[\p{L}\p{N}-]{3,}/gu) || []);
  const budget=Math.min(capability.documents.maxContextChars,capability.contextTokens || Infinity);
  const split = chunks.flatMap(chunk=>chunk.text.match(/[\s\S]{1,1800}/gu)?.map(text=>({
    reference:chunk.reference,text,
  })) || []).map((chunk,index)=>({...chunk,id:`D${index+1}`}));
  const rank=split.map((chunk,index)=>{
    const lower=(chunk.reference+' '+chunk.text).toLowerCase();
    let score=0;
    for (const word of words) if (lower.includes(word)) score++;
    return {chunk,index,score};
  }).sort((a,b)=>b.score-a.score || a.index-b.index);
  const selected=[];
  let size=0;
  for (const row of rank) {
    const cost=JSON.stringify(row.chunk).length+1;
    if (size+cost>budget) continue;
    size+=cost;
    selected.push(row);
  }
  if (!selected.length) fail(422,'provider_context_limit');
  const sources=selected.sort((a,b)=>a.index-b.index).map(row=>row.chunk);
  return {sources,coverage:{selected:sources.length,total:split.length}};
}

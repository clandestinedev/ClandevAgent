import {Buffer} from 'node:buffer';
import ipaddr from 'ipaddr.js';
import {empty, fail, field, json, mac, uuid} from './common.js';

const providers = ['openai_compatible','anthropic','gemini'];
const workerModel = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const capabilities = ['streaming','vision','web_search','image_generation','code','agent_tools'];

function publicIP(ip) {
  try { return ipaddr.process(ip).range() === 'unicast'; }
  catch { return false; }
}
async function endpoint(value) {
  let url;
  try { url = new URL(field(value,500)); } catch { fail(400,'invalid_base_url'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) fail(400,'invalid_base_url');
  const host = url.hostname.replace(/^\[|\]$/g,'');
  if (ipaddr.isValid(host)) {
    if (!publicIP(host)) fail(400,'endpoint_private');
  } else {
    if (!host.includes('.') || /(?:^|\.)(localhost|local|internal)\.?$/i.test(host)) fail(400,'endpoint_private');
    const ips = await Promise.all(['A','AAAA'].map(async type => {
      const r = await fetch('https://cloudflare-dns.com/dns-query?name='+encodeURIComponent(host)+'&type='+type,
        {headers:{Accept:'application/dns-json'}, redirect:'error'});
      if (!r.ok) fail(400,'invalid_base_url');
      return ((await r.json()).Answer || []).filter(x=>x.type===1 || x.type===28).map(x=>x.data);
    }));
    if (!ips.flat().length || !ips.flat().every(publicIP)) fail(400,'endpoint_private');
  }
  return url.href.replace(/\/+$/,'');
}

async function secret(env, user, config, value, decrypt = false) {
  const key = await crypto.subtle.importKey('raw',Buffer.from(mac(env,'ai',user.id),'base64url'),'AES-GCM',false,['encrypt','decrypt']);
  const iv = decrypt ? Buffer.from(value.iv,'base64') : crypto.getRandomValues(new Uint8Array(12));
  const options = {name:'AES-GCM',iv,additionalData:Buffer.from(config.id)};
  if (decrypt) return Buffer.from(await crypto.subtle.decrypt(options,key,Buffer.from(value.data,'base64'))).toString();
  const data = await crypto.subtle.encrypt(options,key,Buffer.from(value));
  return {iv:Buffer.from(iv).toString('base64'),data:Buffer.from(data).toString('base64')};
}

function builtin(c) {
  const useWorker = !c.env.DEFAULT_AI_API_KEY;
  return {
    id: c.user.id, is_system:true, name:'Clandev Free', provider:'openai_compatible', has_api_key:true,
    model_id:useWorker ? workerModel : c.env.DEFAULT_AI_MODEL_ID,
    base_url:useWorker ? 'https://api.cloudflare.com' : c.env.DEFAULT_AI_BASE_URL,
    capabilities:['streaming','code','agent_tools'], created_at:c.user.created_at, updated_at:c.user.created_at,
  };
}
const view = ({cipher, ...safe}) => safe;
export async function resolveModel(c,id) {
  if (id===c.user.id) return {...builtin(c),apiKey:c.env.DEFAULT_AI_API_KEY};
  const row = c.store.get('ai_config',field(id,64));
  return {...view(row),apiKey:await secret(c.env,c.user,row,row.cipher,true)};
}
export async function models(c, id, data) {
  const {method,store,user,env} = c;
  if (!id && method==='GET') return json([builtin(c),...store.list('ai_config').map(view)]);
  const test = method==='POST' && id==='test';
  const key = test ? data.id : id;
  if (key===user.id) {
    if (method==='GET') return json(builtin(c));
    fail(403,'system_config_locked');
  }
  const old = key && store.get('ai_config',field(key,64));
  if (old && method==='GET') return json(view(old));
  if (old && method==='DELETE') {
    store.del('ai_config',key);
    return empty();
  }
  if (!(test || (old && method==='PATCH') || (!id && method==='POST'))) fail(404,'not_found');
  const row = {
    ...old, id:key || uuid(), name:field(data.name ?? old?.name ?? (test?'Test':''),100),
    provider:data.provider ?? old?.provider, base_url:await endpoint(data.base_url ?? old?.base_url),
    model_id:field(data.model_id ?? old?.model_id,200), capabilities:data.capabilities ?? old?.capabilities ?? ['streaming'],
    is_system:false,has_api_key:true,
  };
  if (!providers.includes(row.provider) || !Array.isArray(row.capabilities) ||
      !row.capabilities.length || !row.capabilities.every(cap=>capabilities.includes(cap))) fail(422,'validation_error');
  if (data.api_key) row.cipher = await secret(env,user,row,field(data.api_key,500));
  else if (!old || old.base_url!==row.base_url || old.provider!==row.provider) fail(400,'missing_api_key');
  if (test) {
    const model = {...view(row),apiKey:await secret(env,user,row,row.cipher,true)};
    const start = Date.now();
    await complete(c,model,'Respond briefly.',[{role:'user',content:'ping'}]);
    return json({ok:true,message:'OK',latency_ms:Date.now()-start});
  }
  return json(view(store.put('ai_config',row)),old?200:201);
}

export function system(c) {
  const u=c.user;
  const memories = u.memory_enabled ? c.store.list('memory','',50).map(x=>x.content).join('\n').slice(0,8000) : '';
  return 'You are ' + (u.ai_nickname || 'Clandev') + ', the assistant inside ClandevAgent. Answer in '+
    (u.locale==='id'?'Bahasa Indonesia':'English')+' unless asked otherwise. Address the user as '+(u.nickname||u.name)+
    ' when appropriate. Be accurate and use clear Markdown. Saved context:\n'+memories;
}

async function post(url,headers,payload,signal) {
  let res;
  const timeout = AbortSignal.timeout(240000);
  try {
    res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload),
      redirect:'error', signal:signal ? AbortSignal.any([signal, timeout]) : timeout});
  } catch {
    signal?.throwIfAborted();
    fail(502,timeout.aborted ? 'provider_timeout' : 'provider_unreachable');
  }
  if (!res.ok) {
    await res.body?.cancel();
    fail(502,[401,403].includes(res.status)?'provider_auth_error':res.status===429?'provider_rate_limited':'provider_error',
      {http_status:res.status,retry_after:Number(res.headers.get('retry-after')) || 0});
  }
  return res;
}

function formatted(m, provider) {
  const images = m.images || [];
  if (provider==='gemini') return {role:m.role==='assistant'?'model':'user',parts:[
    {text:m.content},...images.map(x=>({inlineData:x}))]};
  if (!images.length) return {role:m.role,content:m.content};
  return {role:m.role,content:[{type:'text',text:m.content},...images.map(x=>provider==='anthropic'?
    {type:'image',source:{type:'base64',media_type:x.mimeType,data:x.data}}:
    {type:'image_url',image_url:{url:'data:'+x.mimeType+';base64,'+x.data}})]};
}
function extract(data) {
  if (!data || typeof data !== 'object') fail(502,'provider_format');
  if (data.error || data.type==='error') fail(502,'provider_error');
  const choice = data.choices?.[0];
  if (choice?.finish_reason==='length' || data.candidates?.[0]?.finishReason==='MAX_TOKENS' ||
    data.delta?.stop_reason==='max_tokens' || data.stop_reason==='max_tokens') fail(502,'output_truncated');
  const delta = data.response ?? choice?.delta?.content ?? choice?.message?.content ?? data.delta?.text;
  if (typeof delta==='string') return delta;
  const parts = data.candidates?.[0]?.content?.parts || data.content || delta;
  return Array.isArray(parts) ? parts.filter(p=>!p.thought && (!p.type || p.type==='text'))
    .map(p=>p.text || '').join('') : '';
}
export async function complete(c,model,prompt,history,onDelta,signal) {
  let started = false;
  const notify = onDelta && (text => {
    started = true;
    return onDelta(text);
  });
  let target = model;
  for (let attempt=0; ; attempt++) {
    signal?.throwIfAborted();
    const timer = AbortSignal.timeout(c.trace ? 240000 : 150000);
    const requestSignal = signal ? AbortSignal.any([timer,signal]) : timer;
    const provider = target.is_system && !target.apiKey ? 'workers_ai' : target.provider;
    const start = Date.now();
    c.trace?.({provider,attempt});
    try {
      const result = await completion(c,target,prompt,history,notify,requestSignal);
      requestSignal.throwIfAborted();
      c.trace?.({provider,attempt,elapsed:Date.now()-start});
      return result;
    } catch (err) {
      signal?.throwIfAborted();
      const code = timer.aborted || err.name==='TimeoutError' ? 'provider_timeout' :
        err instanceof SyntaxError ? 'provider_format' : err instanceof TypeError ? 'provider_unreachable' : err.code;
      const status = err.detail?.http_status;
      const fallback = target.is_system && target.apiKey && c.env.AI;
      const transient = ['provider_rate_limited','provider_unreachable','provider_timeout','provider_format'].includes(code)
        || (code==='provider_error' && (!status || status>=500));
      const retry = !started && !attempt && (fallback ? transient || ['provider_auth_error','provider_error'].includes(code)
        : c.trace && transient && !(err.detail?.retry_after>10));
      c.trace?.({provider,attempt,elapsed:Date.now()-start,code:code||'internal_error',status,retry:!!retry});
      if (!retry) {
        if (code && code!==err.code) fail(502,code);
        throw err;
      }
      if (fallback) target={...model,model_id:workerModel,apiKey:null};
      else await new Promise(resolve=>setTimeout(resolve,
        status===429 ? Math.max(3000,(err.detail?.retry_after || 0)*1000) : 500));
    }
  }
}
async function completion(c,model,prompt,history,onDelta,signal) {
  const {apiKey,provider,model_id} = model;
  const messages=history.map(x=>formatted(x,provider));
  const streaming=!!onDelta && model.capabilities.includes('streaming');
  let res;
  if (model.is_system && !apiKey) {
    if (!c.env.AI) fail(503,'provider_unreachable');
    signal?.throwIfAborted();
    let out;
    try {
      const request=c.env.AI.run(model_id,{messages:[{role:'system',content:prompt},...messages],stream:streaming,max_tokens:4096});
      out=await Promise.race([request,new Promise((_,reject)=>
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))]);
    } catch { fail(502,'provider_unreachable'); }
    signal?.throwIfAborted();
    res=out instanceof ReadableStream ? new Response(out,{headers:{'Content-Type':'text/event-stream'}}) : Response.json(out);
  } else {
    const root = model.base_url.replace(/\/(chat\/completions|images\/generations|models|messages)\/?$/,'');
    if (provider==='gemini') {
      const suffix = streaming ? ':streamGenerateContent?alt=sse' : ':generateContent';
      res=await post(root+'/models/'+encodeURIComponent(model_id.replace(/^models\//,''))+suffix,
        {'x-goog-api-key':apiKey},{systemInstruction:{parts:[{text:prompt}]},contents:messages},signal);
    } else if (provider==='anthropic') {
      res=await post(root+'/messages',{'x-api-key':apiKey,'anthropic-version':'2023-06-01'},
        {system:prompt,messages,model:model_id,max_tokens:4096,stream:streaming},signal);
    } else {
      res=await post(root+'/chat/completions',{Authorization:'Bearer '+apiKey},
        {messages:[{role:'system',content:prompt},...messages],model:model_id,stream:streaming,
          ...(model.is_system && c.trace && model_id.startsWith('deepseek/') ? {thinking:{type:'disabled'}} : {})},signal);
    }
  }
  let result='';
  const emit=async text=>{
    if (!text) return;
    if (result.length+text.length>500000) fail(502,'provider_error');
    result+=text;
    await onDelta?.(text);
  };
  if (res.headers.get('content-type')?.includes('text/event-stream')) {
    let pending='';
    const line=async raw=>{
      if (!raw.startsWith('data:')) return;
      const text=raw.slice(5).trim();
      if (text && text!=='[DONE]') await emit(extract(JSON.parse(text)));
    };
    const decoder=new TextDecoder();
    for await (const chunk of res.body) {
      signal.throwIfAborted();
      const lines=(pending+decoder.decode(chunk,{stream:true})).split('\n');
      pending=lines.pop();
      if (pending.length>2000000) fail(502,'provider_format');
      for (const item of lines) await line(item);
    }
    await line(pending+decoder.decode());
  } else await emit(extract(await res.json()));
  if (!result.trim()) fail(502,'provider_format');
  return result;
}

export async function search(env,query) {
  if (!env.TAVILY_API_KEY) fail(400,'web_search_unavailable');
  try {
    const res=await post('https://api.tavily.com/search',{Authorization:'Bearer '+env.TAVILY_API_KEY},
      {query:query.slice(0,400),max_results:5}, AbortSignal.timeout(30000));
    return (await res.json()).results.filter(r=>/^https?:\/\//.test(r.url))
      .map(r=>({title:r.title || r.url,url:r.url,snippet:(r.content||'').slice(0,500)}));
  } catch { fail(502,'web_search_failed'); }
}
export async function generateImage(model,prompt) {
  if (!model.capabilities.includes('image_generation') || model.provider==='anthropic') fail(400,'image_generation_not_supported');
  if (model.provider==='gemini') {
    const res=await post(model.base_url+'/models/'+encodeURIComponent(model.model_id.replace(/^models\//,''))+':generateContent',
      {'x-goog-api-key':model.apiKey},{contents:[{parts:[{text:prompt}]}],generationConfig:{responseModalities:['IMAGE','TEXT']}});
    const image=(await res.json()).candidates?.[0]?.content?.parts?.find(x=>x.inlineData)?.inlineData;
    if (!image) fail(502,'provider_error');
    return Buffer.from(image.data,'base64');
  }
  const res=await post(model.base_url.replace(/\/(chat\/completions|images\/generations)$/,'')+'/images/generations',
    {Authorization:'Bearer '+model.apiKey},{model:model.model_id,prompt,n:1,response_format:'b64_json'});
  const image=(await res.json()).data?.[0];
  if (image?.b64_json) return Buffer.from(image.b64_json,'base64');
  if (!image?.url) fail(502,'provider_error');
  const url=new URL(image.url);
  await endpoint(url.origin);
  const img=await fetch(url,{redirect:'error'});
  if (!img.ok || !img.headers.get('content-type')?.startsWith('image/') || Number(img.headers.get('content-length'))>20*1024*1024) fail(502,'provider_error');
  return new Uint8Array(await img.arrayBuffer());
}

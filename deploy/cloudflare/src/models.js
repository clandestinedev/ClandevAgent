import {Buffer} from 'node:buffer';
import ipaddr from 'ipaddr.js';
import {empty, fail, field, json, mac, uuid} from './common.js';
import {conversationCharacters, modelProfile, workerModel} from './model-capabilities.js';
import {readCompletion, readProviderError} from './provider-response.js';

const providers = ['openai_compatible','anthropic','gemini'];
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
  const model = {
    id: c.user.id, is_system:true, name:'Clandev Free', provider:'openai_compatible', has_api_key:true,
    model_id:useWorker ? workerModel : c.env.DEFAULT_AI_MODEL_ID,
    base_url:useWorker ? 'https://api.cloudflare.com' : c.env.DEFAULT_AI_BASE_URL,
    capabilities:['streaming','code','agent_tools'], created_at:c.user.created_at, updated_at:c.user.created_at,
  };
  const execution = modelProfile(c.env, {...model, apiKey:c.env.DEFAULT_AI_API_KEY});
  return {...model, execution, capabilities:execution.image.mode === 'auxiliary' ? [...model.capabilities,'vision'] : model.capabilities};
}
const view = (env, {cipher, ...safe}) => ({...safe, execution:modelProfile(env,safe)});
export async function resolveModel(c,id) {
  if (id===c.user.id) return {...builtin(c),apiKey:c.env.DEFAULT_AI_API_KEY};
  const row = c.store.get('ai_config',field(id,64));
  return {...view(c.env,row),apiKey:await secret(c.env,c.user,row,row.cipher,true)};
}
export async function models(c, id, data) {
  const {method,store,user,env} = c;
  if (!id && method==='GET') return json([builtin(c),...store.list('ai_config').map(row=>view(env,row))]);
  const test = method==='POST' && id==='test';
  const key = test ? data.id : id;
  if (key===user.id) {
    if (method==='GET') return json(builtin(c));
    fail(403,'system_config_locked');
  }
  const old = key && store.get('ai_config',field(key,64));
  if (old && method==='GET') return json(view(env,old));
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
    const model = {...view(c.env,row),apiKey:await secret(env,user,row,row.cipher,true)};
    const start = Date.now();
    await complete(c,model,'Respond briefly.',[{role:'user',content:'ping'}]);
    return json({ok:true,message:'OK',latency_ms:Date.now()-start});
  }
  return json(view(env,store.put('ai_config',row)),old?200:201);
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
  if (!res.ok) await readProviderError(res);
  return res;
}

function formatted(message, provider) {
  const images = message.images || [];
  if (provider === 'gemini') return {role:message.role === 'assistant' ? 'model' : 'user', parts:[
    {text:message.content}, ...images.map(({mimeType,data}) => ({inlineData:{mimeType,data}})),
  ]};
  if (!images.length) return {
    role:message.role, content:message.content,
    ...(message.tool_calls && {tool_calls:message.tool_calls}),
    ...(message.tool_call_id && {tool_call_id:message.tool_call_id}),
    ...(message.reasoning_content && {reasoning_content:message.reasoning_content}),
  };
  const content = images.map(({mimeType,data}) => provider === 'anthropic' ?
    {type:'image',source:{type:'base64',media_type:mimeType,data}} :
    {type:'image_url',image_url:{url:'data:'+mimeType+';base64,'+data}});
  if (message.content) content.unshift({type:'text',text:message.content});
  return {role:message.role,content};
}

const recoverableProvider = new Set(['provider_rate_limited','provider_unreachable','provider_timeout',
  'provider_format','provider_invalid_json','provider_invalid_envelope','provider_empty_response',
  'provider_unavailable','provider_unexpected_tools']);

function fitHistory(history) {
  let remaining = conversationCharacters;
  const result = [];
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    const size = (message.content?.length || 0) + JSON.stringify(message.tool_calls || []).length +
      (message.reasoning_content?.length || 0);
    if (size > remaining) {
      if (!result.length || message.role === 'tool' || message.tool_calls) fail(413,'provider_context_limit');
      break;
    }
    result.push(message);
    remaining -= size;
  }
  return result.reverse();
}

export async function complete(c,model,prompt,history,onDelta,signal,options = {}) {
  const strategy = options.strategy || 'text';
  const inputs = fitHistory(history);
  const hasImages = inputs.some(message => message.images?.length);
  const profile = modelProfile(c.env,model);
  if (hasImages && profile.image.mode !== 'native') fail(400,'vision_not_supported');
  if (strategy !== 'text' && strategy !== profile.strategy) fail(400,'provider_unsupported_parameter');
  let started = false;
  const notify = onDelta && (text => {
    started = true;
    return onDelta(text);
  });
  let target = model;
  let activeStrategy = strategy;
  for (let attempt=0; attempt<2; attempt++) {
    signal?.throwIfAborted();
    const timer = AbortSignal.timeout(c.trace ? 90000 : 120000);
    const requestSignal = signal ? AbortSignal.any([timer,signal]) : timer;
    const provider = target.is_system && !target.apiKey ? 'workers_ai' : target.provider;
    const start = Date.now();
    const meta = {provider, model:target.is_system ? target.model_id : undefined, attempt, strategy:activeStrategy};
    try {
      const result = await completion(c,target,prompt,inputs,notify,requestSignal,activeStrategy,options,meta);
      requestSignal.throwIfAborted();
      c.trace?.({...meta,stage:'complete',elapsed:Date.now()-start});
      if (target !== model) c.onFallback?.({provider,model:target.model_id});
      return result;
    } catch (err) {
      signal?.throwIfAborted();
      const code = timer.aborted || err.name === 'TimeoutError' ? 'provider_timeout' :
        err.name === 'TypeError' && !err.code ? 'provider_unreachable' : err.code;
      const status = err.detail?.http_status;
      const thinkingRejected = code === 'provider_unsupported_parameter' && err.detail?.parameter === 'thinking' && !c.omitThinking;
      const compatible = activeStrategy === 'text' || options.allowTextFallback;
      const fallback = compatible && !hasImages && target.is_system && target.apiKey && c.env.AI;
      const transient = recoverableProvider.has(code) || (code === 'provider_error' && (!status || status >= 500));
      const retry = !started && !attempt && (thinkingRejected || (fallback ? transient || ['provider_auth_error','provider_forbidden','provider_error'].includes(code)
        : c.trace && transient && !['provider_empty_response','provider_invalid_json','provider_invalid_envelope','provider_unexpected_tools'].includes(code)
          && !(err.detail?.retry_after > 8)));
      c.trace?.({...meta,stage:err.detail?.stage || 'request',elapsed:Date.now()-start,
        code:code || 'internal_error',providerCode:err.detail?.provider_code,status,retry:!!retry,
        outputTokens:err.detail?.output_tokens,reasoningTokens:err.detail?.reasoning_tokens});
      if (!retry) {
        if (code && code !== err.code) fail(502,code);
        throw err;
      }
      if (thinkingRejected) c.omitThinking = true;
      else if (fallback) {
        target = {...model, model_id:workerModel, apiKey:null};
        activeStrategy = 'text';
      } else await abortable(new Promise(resolve=>setTimeout(resolve,
        status === 429 ? Math.max(1000,(err.detail?.retry_after || 0)*1000) : 500)),requestSignal);
    }
  }
}

export async function abortable(promise, signal) {
  signal.throwIfAborted();
  let cancel;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
    })]);
  } finally { signal.removeEventListener('abort',cancel); }
}

async function completion(c,model,prompt,history,onDelta,signal,strategy,options,meta) {
  const {apiKey,provider,model_id} = model;
  const profile = modelProfile(c.env,model);
  const messages = history.map(x=>formatted(x,provider));
  const streaming = !!onDelta && profile.streaming && strategy === 'text';
  let res;
  const report = payload => c.trace?.({...meta,stage:'request',parameters:Object.keys(payload)});
  if (model.is_system && !apiKey) {
    if (!c.env.AI) fail(503,'provider_unreachable');
    const payload = {messages:[{role:'system',content:prompt},...messages],stream:streaming,max_tokens:profile.maxOutputTokens};
    report(payload);
    let out;
    try {
      out = await abortable(c.env.AI.run(model_id,payload),signal);
    } catch (err) {
      signal.throwIfAborted();
      const status = Number(err?.status);
      fail(502,status === 429 ? 'provider_rate_limited' : 'provider_unavailable',
        {stage:'binding',http_status:Number.isInteger(status) ? status : undefined});
    }
    res = out instanceof ReadableStream ? new Response(out,{headers:{'Content-Type':'text/event-stream'}}) : Response.json(out);
  } else {
    const root = model.base_url.replace(/\/(chat\/completions|images\/generations|models|messages)\/?$/,'');
    if (provider === 'gemini') {
      const suffix = streaming ? ':streamGenerateContent?alt=sse' : ':generateContent';
      const payload = {systemInstruction:{parts:[{text:prompt}]},contents:messages};
      report(payload);
      res = await post(root+'/models/'+encodeURIComponent(model_id.replace(/^models\//,''))+suffix,
        {'x-goog-api-key':apiKey},payload,signal);
    } else if (provider === 'anthropic') {
      const payload = {system:prompt,messages,model:model_id,max_tokens:profile.maxOutputTokens,stream:streaming};
      report(payload);
      res = await post(root+'/messages',{'x-api-key':apiKey,'anthropic-version':'2023-06-01'},payload,signal);
    } else {
      const payload = {messages:[{role:'system',content:prompt},...messages],model:model_id,stream:streaming,
        ...(profile.maxOutputTokens && {max_tokens:c.trace && profile.agentOutputTokens ? profile.agentOutputTokens : profile.maxOutputTokens}),
        ...(c.trace && profile.disableThinkingForAgent && !c.omitThinking && {thinking:{type:'disabled'}}),
        ...(strategy === 'json_object' && {response_format:{type:'json_object'}}),
        ...(strategy === 'native_tools' && {tools:options.tools,tool_choice:'auto'})};
      report(payload);
      res = await post(root+'/chat/completions',{Authorization:'Bearer '+apiKey},payload,signal);
    }
  }
  c.trace?.({...meta,stage:'response',status:res.status});
  return readCompletion(res,onDelta,signal,strategy === 'native_tools',options.documentMapping === true);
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

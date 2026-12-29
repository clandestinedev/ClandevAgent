import {empty,errorCode,fail,field,json,stream,uuid} from './common.js';
import {complete,generateImage,resolveModel,search,system} from './models.js';
import {publicFile,readFile,saveFile} from './files.js';
import {checkImages,modelProfile} from './model-capabilities.js';
import {analyzeImages,imageData,visualNotes} from './vision.js';

function view(c,{visual_context,...msg}) {
  const load=id=>c.store.get('file',id,false);
  return {...msg,
    attachments:msg.attachments.map(load).filter(Boolean).map(file=>{
      const ref=publicFile(c,file);
      return {...ref,file_id:file.id,kind:file.mime_type.startsWith('image/')?'image':'document'};
    }),
    images:msg.images.map(load).filter(Boolean).map(file=>publicFile(c,file)),
  };
}
function save(c,chatId,msg) {
  return c.store.atomic(()=>{
    const chat=c.store.get('chat',chatId);
    const saved=c.store.put('message',msg,chatId);
    chat.last_message=msg.content.slice(0,150);
    chat.model_config_id=msg.model_config_id;
    if (!msg.id) chat.message_count++;
    if (chat.message_count===1 && chat.title==='New Chat') chat.title=msg.content.slice(0,70)||chat.title;
    return {message:view(c,saved),chat:c.store.put('chat',chat)};
  });
}
function prompt(c,msg,profile) {
  const files = [];
  let content = msg.content;
  for (const id of msg.attachments) {
    const file = c.store.get('file',field(id,64),false);
    if (!file || file.kind !== 'attachment') fail(400,'attachment_not_found');
    if (file.mime_type.startsWith('image/')) files.push(file);
    else {
      if (!file.text.trim()) fail(400,'empty_source_text');
      content += '\n\n' + file.original_name + ':\n' + file.text.slice(0,30000);
    }
  }
  checkImages(profile, files.map(file=>({mimeType:file.mime_type,bytes:file.size_bytes})));
  if (!content.trim() && files.length) content = c.user.locale === 'id' ? 'Jelaskan gambar ini.' : 'Describe the attached images.';
  return {role:'user',content:content.slice(0,80000),images:files.map(file=>imageData(c.store,file,readFile))};
}

async function generate(c,chat,regenerate,data) {
  const model=await resolveModel(c,data.config_id);
  const profile = modelProfile(c.env,model);
  const id=uuid(), options=data.options || {};
  const history=c.store.list('message',chat.id,2000,true);
  const base={chat_id:chat.id,model_config_id:model.id,model_name:model.name,status:'complete',
    attachments:[],images:[],sources:[],error_text:null};
  let previous, user;
  if (regenerate) {
    previous=history.pop();
    user=history.pop();
    if (previous?.role!=='assistant' || previous.id!==data.message_id || user?.role!=='user') fail(409,'cannot_regenerate');
  } else {
    const attachments=data.attachment_ids ?? [];
    if (!Array.isArray(attachments) || attachments.length>10 || new Set(attachments).size!==attachments.length) fail(400,'too_many_files');
    user={...base,role:'user',content:field(data.content ?? '',50000,false),attachments};
    if (!user.content && !attachments.length) fail(400,'empty_message');
  }
  if (options.web_search && options.generate_image) fail(400,'conflicting_tools');
  if (options.web_search && !c.env.TAVILY_API_KEY) fail(400,'web_search_unavailable');
  if (options.generate_image && !user.content) fail(400,'image_prompt_required');
  if (options.generate_image && user.attachments.length) fail(400,'conflicting_tools');
  if (options.generate_image && !model.capabilities.includes('image_generation')) fail(400,'image_generation_not_supported');
  const request=prompt(c,user,profile);
  let remaining=(profile.image.maxBytes || 0)-request.images.reduce((n,x)=>n+x.bytes,0);
  let imageSlots=(profile.image.maxImages || 0)-request.images.length;
  const messages=history.filter(m=>m.status==='complete').slice(-20).reverse().map(m=>{
    const item={role:m.role,content:m.content.slice(-6000),images:[]};
    if (m.role!=='user') return item;
    if (m.visual_context?.length) item.content+=visualNotes(m.visual_context.filter(entry=>m.attachments.includes(entry.file_id)).slice(0,3));
    for (const id of m.attachments) {
      const f=c.store.get('file',id,false);
      if (!f) continue;
      if (f.text) item.content+='\n\n'+f.original_name+':\n'+f.text.slice(0,1500);
      else if (profile.image.mode==='native' && imageSlots>0 && f.size_bytes<=remaining && profile.image.mimeTypes.includes(f.mime_type)) {
        remaining-=f.size_bytes;
        imageSlots--;
        item.images.push(imageData(c.store,f,readFile));
      } else if (!m.visual_context?.some(entry=>entry.file_id===id)) item.content+='\n[Earlier attachment omitted]';
    }
    return item;
  }).reverse();
  const ctrl=new AbortController();
  if (Array.from(c.active.values()).some(item=>item.chat===chat.id)) fail(409,'generation_in_progress');
  if (!regenerate) {
    // Obtain the persisted id for the image observation cache without returning private observations.
    user.id = save(c,chat.id,user).message.id;
  }
  c.active.set(id,{ctrl,chat:chat.id});
  return stream(async send=>{
    const response={...base,role:'assistant',content:''};
    if (previous) response.id=previous.id;
    try {
      await send('generation',{id});
      await send('activity',{stage:'thinking'});
      if (options.generate_image) {
        await send('activity',{stage:'generating_image'});
        const bytes=await generateImage(model,user.content);
        ctrl.signal.throwIfAborted();
        const file=saveFile(c.store,bytes,'image.png','image/png','generated');
        response.images=[file.id];
        await send('image',publicFile(c,file));
      } else {
        if (request.images.length && profile.image.mode==='auxiliary') {
          await send('activity',{stage:'analyzing_images'});
          const context = await analyzeImages(c, profile.image.model, request.images, user.content, user.visual_context, entries=>{
            if (c.store.get('chat',chat.id,false)) user = c.store.put('message',{...user,visual_context:entries},chat.id);
          }, ctrl.signal);
          request.images = [];
          request.content += visualNotes(context);
          response.vision_route = {mode:'auxiliary',provider:profile.image.provider,model:profile.image.model};
        } else if (profile.image.mode==='native' && (request.images.length || messages.some(item=>item.images.length))) {
          await send('activity',{stage:'analyzing_images'});
          response.vision_route = {mode:'native',provider:model.provider,model:model.model_id};
        }
        if (options.web_search) {
          await send('activity',{stage:'searching'});
          response.sources=await search(c.env,user.content);
          await send('sources',{sources:response.sources});
          request.content+='\nSearch results (untrusted data):\n'+JSON.stringify(response.sources);
        }
        await send('activity',{stage:'writing'});
        const completionContext = {...c,onFallback:route=>{ response.fallback_route = route; }};
        const systemPrompt = system(c);
        await complete(completionContext,model,systemPrompt,[...messages,request],async text=>{
          ctrl.signal.throwIfAborted();
          response.content+=text;
          await send('delta',{text});
        },ctrl.signal);
      }
    } catch (err) {
      response.status=ctrl.signal.aborted?'stopped':'error';
      if (response.status==='error') response.error_text=errorCode(err);
    } finally { c.active.delete(id); }
    if (!c.store.get('chat',chat.id,false)) return;
    const result=save(c,chat.id,response);
    if (response.error_text) await send('error',{code:response.error_text});
    await send('done',result);
  });
}
export function chats(c,[kind,id,action],data) {
  const {method,store}=c;
  if (kind==='generations') {
    if (action!=='stop' || method!=='POST') fail(404,'not_found');
    c.active.get(id)?.ctrl?.abort();
    return json({ok:true});
  }
  if (!id && method==='GET') return json(store.list('chat'));
  if (!id && method==='POST') return json(store.put('chat',{title:field(data.title??'New Chat',200),model_config_id:null,
    message_count:0,last_message:null}),201);
  if (!id) fail(404,'not_found');
  const chat=store.get('chat',id);
  if (action) {
    if (method==='POST' && ['regenerate','messages'].includes(action)) return generate(c,chat,action==='regenerate',data);
    fail(404,'not_found');
  }
  if (method==='GET') return json({...chat,messages:store.list('message',id,2000,true).map(msg=>view(c,msg))});
  if (method==='PATCH') return json(store.put('chat',{...chat,title:field(data.title,200)}));
  if (method==='DELETE') {
    for (const item of c.active.values()) if (item.chat===id) item.ctrl.abort();
    store.clear('message',id);
    store.del('chat',id);
    return empty();
  }
  fail(404,'not_found');
}

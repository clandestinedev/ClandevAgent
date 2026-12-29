import {ApiError, body, errorCode, fail, handle, json} from './common.js';
import {Store, memories} from './store.js';
import {models} from './models.js';
import {chats} from './chats.js';
import {documents, processJob} from './documents.js';
import {code} from './code.js';
import {processRun} from './code-agent.js';
import {visionQuota} from './vision.js';

async function input(req,isSourceUpload) {
  if (!['POST','PUT','PATCH'].includes(req.method)) return {};
  const type=req.headers.get('content-type') || '';
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(type)) {
    if (isSourceUpload) fail(415,'invalid_multipart');
    return body(req);
  }
  const limit=21*1024*1024;
  const sizeCode=isSourceUpload?'upload_body_limit':'file_too_large';
  if (Number(req.headers.get('content-length'))>limit) fail(413,sizeCode);
  if (!req.body) fail(400,isSourceUpload?'invalid_multipart':'invalid_file');
  let size=0;
  const bounded=req.body.pipeThrough(new TransformStream({transform(bytes,controller) {
    size+=bytes.byteLength;
    if (size>limit) { controller.error(new Error(sizeCode)); return; }
    controller.enqueue(bytes);
  }}));
  try {
    const multipart=await new Response(bounded,{headers:{'Content-Type':type}}).formData();
    if (isSourceUpload && multipart.getAll('file').length!==1) fail(400,'file_part_missing');
    return Object.fromEntries(multipart);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (size>limit) fail(413,sizeCode);
    fail(400,isSourceUpload?'invalid_multipart':'invalid_file');
  }
}

export class Workspace {
  constructor(ctx,env) {
    this.ctx=ctx;
    this.env=env;
    this.store=new Store(ctx);
    this.active=new Map();
    this.events=new EventTarget();
  }
  fetch(req) {
    return handle(async()=>{
      const url=new URL(req.url);
      if (url.hostname==='internal' && url.pathname==='/__vision-quota' && req.method==='POST') {
        return visionQuota(this.ctx.storage,this.env,req);
      }
      if (url.pathname==='/health') {
        this.store.sql.exec('SELECT 1').one();
        return json({ok:true});
      }
      const path=url.pathname.slice(8).split('/');
      const [kind,id]=path;
      const user=JSON.parse(decodeURIComponent(req.headers.get('X-Workspace-User')));
      const c={env:this.env,store:this.store,user,method:req.method,url,active:this.active,events:this.events,
        requestId:req.headers.get('X-Document-Request-Id'),
        enqueue:(type,data)=>this.enqueue(type,data,user)};
      const isSourceUpload=kind==='files' && !id && req.method==='POST' && url.searchParams.get('kind')==='drop_source';
      if (isSourceUpload) {
        let stage='multipart';
        try {
          const data=await input(req,true);
          c.documentStage=value=>{ stage=value; };
          c.documentSignal=req.signal;
          stage='validate';
          const response=await documents(c,path,data);
          console.info(JSON.stringify({event:'document_upload',id:c.requestId,stage:'ready',status:response.status}));
          return response;
        } catch (error) {
          console.warn(JSON.stringify({event:'document_upload',id:c.requestId,stage,status:error.status || 500,
            code:errorCode(error),exception:error.detail?.exception}));
          throw error;
        }
      }
      const data=await input(req,false);
      if (kind==='memories' && path.length<=2) return memories(c.store,c.method,id,data);
      if (kind==='ai-configs' && path.length<=2) return models(c,id,data);
      if (['chats','generations'].includes(kind)) return chats(c,path,data);
      if (['files','templates','drop-doc'].includes(kind)) return documents(c,path,data);
      if (kind==='code') return code(c,path.slice(1),data);
      fail(404,'not_found');
    });
  }
  // Alarms survive the HTTP client disconnecting and the object being evicted.
  async enqueue(type,data,user) {
    this.store.put('queue',{id:data.id,type,user});
    if (await this.ctx.storage.getAlarm()===null) await this.ctx.storage.setAlarm(Date.now());
    return json(data,type==='run'?201:202);
  }
  async alarm() {
    const item=this.store.list('queue','',1,true)[0];
    if (!item) return;
    const c={env:this.env,store:this.store,user:item.user,active:this.active,events:this.events};
    if (item.type==='job') await processJob(c,item.id);
    else await processRun(c,item.id);
    this.store.del('queue',item.id);
    if (this.store.list('queue','',1).length) await this.ctx.storage.setAlarm(Date.now());
  }
}

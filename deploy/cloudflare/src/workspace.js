import {body, fail, handle, json} from './common.js';
import {Store, memories} from './store.js';
import {models} from './models.js';
import {chats} from './chats.js';
import {documents, processJob} from './documents.js';
import {code} from './code.js';
import {processRun} from './code-agent.js';

async function input(req) {
  if (!['POST','PUT','PATCH'].includes(req.method)) return {};
  if (!req.headers.get('content-type')?.startsWith('multipart/form-data')) return body(req);
  if (Number(req.headers.get('content-length'))>21*1024*1024) fail(413,'file_too_large');
  try { return Object.fromEntries(await req.formData()); }
  catch { fail(400,'invalid_file'); }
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
      if (url.pathname==='/health') {
        this.store.sql.exec('SELECT 1').one();
        return json({ok:true});
      }
      const path=url.pathname.slice(8).split('/');
      const [kind,id]=path;
      const user=JSON.parse(decodeURIComponent(req.headers.get('X-Workspace-User')));
      const c={env:this.env,store:this.store,user,method:req.method,url,active:this.active,events:this.events,
        enqueue:(type,data)=>this.enqueue(type,data,user)};
      const data=await input(req);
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

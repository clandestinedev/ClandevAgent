import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import { filesApi, resolveUrl } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS, MAX_UPLOAD_BYTES, isAllowed, releasePicked, uploadPickedFile, type PickedFile } from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { useActivity } from '@/store/activity';
import { useToast } from '@/store/toast';
import type { AttachmentRef } from '@/types/api';

type QueueItem = { file:PickedFile; kind:AttachmentRef['kind']; uploadId:string };
export interface Transfer {
  name:string;
  ratio:number;
  failed:boolean;
  cancel:()=>void;
  retry:()=>void;
}

export function useAttachments() {
  const {t}=useI18n();
  const {showToast}=useToast();
  const { startTask,finishTask }=useActivity();
  const [pending,setPending]=useState<AttachmentRef[]>([]);
  const [transfer,setTransfer]=useState<Transfer|null>(null);
  const queue=useRef<QueueItem[]>([]);
  const current=useRef<AbortController|null>(null);
  const mounted=useRef(true);

  const release=(item:QueueItem)=>releasePicked(item.file.uri).catch(()=>{
    if (mounted.current) showToast(t('errors.storage'),'danger');
  });
  const cancel=()=>{
    current.current?.abort();
    for (const item of queue.current.splice(0)) void release(item);
    current.current=null;
    if (mounted.current) setTransfer(null);
  };
  useEffect(()=>{
    mounted.current=true;
    return ()=>{ mounted.current=false; cancel(); };
  },[]);

  const next=async ()=>{
    const item=queue.current[0];
    if (!item || current.current) return;
    const {file,kind,uploadId}=item;
    const controller=new AbortController();
    current.current=controller;
    const taskId='upload-'+uploadId;
    const state={name:file.name,ratio:0,failed:false,cancel,retry:()=>void next()};
    setTransfer(state);
    startTask({id:taskId,kind:'upload',title:file.name,stage:'working',stoppable:true,stop:cancel});
    try {
      const stored=await uploadPickedFile(file,'attachment',{uploadId,signal:controller.signal,progress:ratio=>{
        if (current.current===controller) setTransfer({...state,ratio});
      }});
      if (controller.signal.aborted) {
        finishTask(taskId,'stopped');
        await filesApi.remove(stored.id);
        return;
      }
      setPending(prev=>[...prev,{file_id:stored.id,kind,original_name:stored.original_name,
        mime_type:stored.mime_type,size_bytes:stored.size_bytes,content_url:resolveUrl(stored.content_url)}]);
      finishTask(taskId,'done');
      current.current=null;
      queue.current.shift();
      void release(item);
      if (queue.current.length) void next();
      else setTransfer(null);
    } catch(error) {
      if (controller.signal.aborted) { finishTask(taskId,'stopped'); return; }
      current.current=null;
      finishTask(taskId,'failed','upload_failed');
      setTransfer({...state,failed:true});
      showToast(describeError(error,t),'danger');
    }
  };

  const handlePicked=(files:PickedFile[],kind:AttachmentRef['kind'])=>{
    let reason='';
    if (queue.current.length || pending.length+files.length>6) reason=t('attachments.limitReached');
    else if (files.some(f=>!isAllowed(f.name,kind==='image'?IMAGE_EXTENSIONS:DOCUMENT_EXTENSIONS))) reason=t('attachments.unsupported');
    else if (files.some(f=>f.size===0 || (f.size || 0)>MAX_UPLOAD_BYTES))
      reason=t('attachments.tooLarge',{size:formatBytes(MAX_UPLOAD_BYTES)});
    else if (kind==='image' && pending.filter(p=>p.kind==='image').reduce((sum,p)=>sum+p.size_bytes,0)+
      files.reduce((sum,f)=>sum+(f.size || 0),0)>12*1024*1024) reason=t('attachments.tooLarge',{size:'12 MB'});
    if (reason || !mounted.current) {
      files.forEach(file=>void releasePicked(file.uri).catch(()=>undefined));
      if (mounted.current) showToast(reason,'danger');
      return;
    }
    queue.current=files.map((file,index)=>({file,kind,uploadId:
      Date.now()+'-'+index+'-'+Math.random().toString(36).slice(2)}));
    void next();
  };

  const remove=(id:string)=>{
    setPending(prev=>prev.filter(p=>p.file_id!==id));
    void filesApi.remove(id).catch(error=>showToast(describeError(error,t),'danger'));
  };
  return {pending,setPending,handlePicked,transfer,uploading:!!transfer,remove};
}

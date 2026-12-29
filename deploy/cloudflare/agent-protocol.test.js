import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePlan } from './src/agent-protocol.js';
import { toolPlan } from './src/agent-tools.js';

const plan = {summary:'Two changes',operations:[
  {action:'create',path:'styles.css',content:'body{color:red}'},
  {action:'create',path:'index.html',content:'<link rel="stylesheet" href="styles.css">'},
]};

test('accepts fenced JSON and action arrays and rejects a mixed invalid batch',()=>{
  const files = new Map([['secrets.json','private'],['README.md','# Project']]);
  assert.deepEqual(parsePlan('```json\r\n'+JSON.stringify(plan)+'\r\n```','operations',files),plan);
  assert.deepEqual(parsePlan(JSON.stringify(plan.operations),'operations',files).operations,plan.operations);
  assert.throws(()=>parsePlan(JSON.stringify([...plan.operations,{action:'shell',path:'untrusted'}]),'operations',files),
    {code:'agent_protocol_error'});
  assert.throws(()=>parsePlan(JSON.stringify([{action:'delete',path:'secrets.json'}]),'operations',files),{code:'invalid_path'});
  assert.equal(files.size,2);
});

test('native strategy returns real scoped read results before a validated plan',async t=>{
  const inspected = [{role:'user',content:'Create a synthetic page'}];
  const model = {is_system:true,apiKey:'test-only',provider:'openai_compatible',
    base_url:'https://api.tokenrouter.com/v1',model_id:'deepseek/deepseek-v4.1-flash-1214-free',
    capabilities:['agent_tools','code']};
  const files = new Map([['README.md','# Original fixture'],['secrets.txt','must never send']]);
  const call = (id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
  const respond = tool_calls=>Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls}}]});
  let rounds=0;
  t.mock.method(globalThis,'fetch',async (_url,request)=>{
    const payload = JSON.parse(request.body);
    assert.equal(payload.stream,false);
    assert.ok(payload.tools.some(item=>item.function.name==='submit_plan'));
    if (++rounds===1) return respond([
      call('read-1','read_file',{path:'README.md'}),
      call('read-2','read_file',{path:'secrets.txt'}),
    ]);
    const results = payload.messages.filter(message=>message.role==='tool');
    assert.equal(results[0].tool_call_id,'read-1');
    assert.match(results[0].content,/# Original fixture/);
    assert.match(results[1].content,/file_not_available/);
    assert.ok(!request.body.includes('must never send'));
    return respond([call('plan-1','submit_plan',{plan_json:JSON.stringify(plan)})]);
  });
  const c={env:{DEFAULT_AI_AGENT_MODE:'native_tools'}};
  const result = await toolPlan(c,model,'Plan a project',inspected,new AbortController().signal,files);
  assert.deepEqual(parsePlan(result,'operations',files),plan);
  assert.equal(rounds,2);
  assert.equal(files.size,2);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { complete, search } from './src/models.js';

const model = { is_system: true, provider: 'openai_compatible', model_id: 'primary',
  apiKey: 'test-only', base_url: 'https://model.test/v1', capabilities: ['streaming'] };
const messages = [{ role: 'user', content: 'Hello' }];

test('Drop Doc accepts a structured Workers AI mapping after an HTTP 429', async t => {
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:429}));
  const mapping={sections:[{block_ids:['b0'],content:'Reference QA-35 [D1]'}],warnings:[]};
  const context={env:{AI:{run:async()=>({response:mapping,choices:[{finish_reason:'stop',message:{content:null}}]})}}};
  const text=await complete(context,model,'Map the document',messages,undefined,undefined,{documentMapping:true});
  assert.deepEqual(JSON.parse(text),mapping);
  await assert.rejects(complete(context,model,'Standard chat',messages),{code:'provider_empty_response'});
});

test('built-in chat falls back on quota or provider failures before the first delta', async t => {
  const calls = [];
  const AI = { run: async (id, input) => {
    calls.push({id, input});
    if (!input.stream) return { response: 'OK' };
    return new Response('data: {"response":"OK"}\n\ndata: [DONE]\n\n').body;
  } };
  const ctx = { env: { AI } };
  const req = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const output = [];
  const routes = [];
  ctx.onFallback = route => routes.push(route);
  assert.equal(await complete(ctx, model, 'system', messages, chunk => output.push(chunk)), 'OK');
  assert.deepEqual(routes,[{provider:'workers_ai',model:'@cf/meta/llama-3.3-70b-instruct-fp8-fast'}]);
  assert.deepEqual(output, ['OK']);
  assert.equal(calls[0].id, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(JSON.stringify(calls).includes(model.apiKey), false);
  req.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  assert.equal(await complete(ctx, model, 'system', messages), 'OK');
  assert.equal(calls.length, 2);
  await assert.rejects(complete(ctx, { ...model, is_system: false }, 'system', messages), { code: 'provider_forbidden' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(complete(ctx, model, 'system', messages, null, controller.signal));
  req.mock.mockImplementation(async () => new Response('data: {"response":"start"}\n\ndata: {"error":"failed"}\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  }));
  await assert.rejects(complete(ctx, model, 'system', messages, chunk => output.push(chunk)), { code: 'provider_error' });
  assert.deepEqual(output, ['OK','start']);
  assert.equal(calls.length, 2);
});

test('search errors stay separate from model authentication failures', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await assert.rejects(search({ TAVILY_API_KEY: 'test-only' }, 'Example'), { code: 'web_search_failed' });
  const [url, request] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://api.tavily.com/search');
  assert.equal(request.headers.Authorization, 'Bearer test-only');
  assert.equal(request.body.includes('test-only'), false);
});

test('HTTP diagnostics distinguish quota, unsupported parameters, malformed and empty replies', async t => {
  const gateway = {...model, is_system:false};
  let response;
  const mock = t.mock.method(globalThis, 'fetch', async () => response);
  const cases = [
    [Response.json({error:{code:'bad_response_status_code',message:'private provider detail'}},{status:429}),
      {code:'provider_rate_limited',detail:{stage:'upstream',http_status:429,retry_after:0,provider_code:'bad_response_status_code',parameter:undefined}}],
    [Response.json({error:{message:'Unsupported parameter: response_format'}},{status:400}),
      {code:'provider_unsupported_structured'}],
    [Response.json({error:{message:'Image input not supported'}},{status:400}),
      {code:'provider_unsupported_image'}],
    [Response.json({choices:[{message:{content:null,reasoning_content:'private reasoning'}}]}),
      {code:'provider_empty_response'}],
    [Response.json({choices:[{finish_reason:'length',message:{content:'partial'}}]}),
      {code:'output_truncated'}],
    [new Response('<html>gateway</html>'),{code:'provider_invalid_json'}],
    [Response.json({unknown:true}),{code:'provider_invalid_envelope'}],
  ];
  for (const [value, expected] of cases) {
    response = value;
    await assert.rejects(complete({env:{}},gateway,'system',messages),expected);
  }
  response = Response.json({success:true,result:{response:'Verified envelope'}});
  assert.equal(await complete({env:{}},gateway,'system',messages),'Verified envelope');
  assert.equal(mock.mock.calls.length,cases.length+1);
});

test('JSON-mode request uses the verified field and falls back to text on the existing Workers binding', async t => {
  const configured = {...model,model_id:'deepseek/deepseek-v4.1-flash-1214-free',
    base_url:'https://api.tokenrouter.com/v1',capabilities:['streaming','code','agent_tools']};
  const traces = [];
  const req = t.mock.method(globalThis,'fetch',async()=>Response.json(
    {choices:[{message:{content:null,reasoning_content:'private text'}}]}));
  const ctx = {env:{AI:{run:async (id,payload)=>{
    assert.equal(id,'@cf/meta/llama-3.3-70b-instruct-fp8-fast');
    assert.equal('response_format' in payload,false);
    return {result:{response:'{"operations":[],"summary":"OK"}'}};
  }}},trace:data=>traces.push(data)};
  assert.match(await complete(ctx,configured,'JSON plan',messages,null,undefined,
    {strategy:'json_object',allowTextFallback:true}),/operations/);
  const payload = JSON.parse(req.mock.calls[0].arguments[1].body);
  assert.deepEqual(payload.response_format,{type:'json_object'});
  assert.deepEqual(payload.thinking,{type:'disabled'});
  assert.equal(payload.max_tokens,8192);
  assert.ok(traces.some(event=>event.code==='provider_empty_response' && event.retry));
  assert.ok(!JSON.stringify(traces).includes('private text'));
});

test('normalizes fragmented SSE across byte boundaries, then stops on truncation', async t => {
  const text = 'data: {"choices":[{"delta":{"content":"Évidence"}}]}\r\n\r\n' +
    'data: {"choices":[{"finish_reason":"length","delta":{}}]}\r\n\r\n';
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({start(controller){
    for (let i=0; i<bytes.length; i+=3) controller.enqueue(bytes.slice(i,i+3));
    controller.close();
  }});
  t.mock.method(globalThis,'fetch',async()=>new Response(body,{headers:{'Content-Type':'text/event-stream'}}));
  const deltas = [];
  await assert.rejects(complete({env:{}},{...model,is_system:false},'system',messages,delta=>deltas.push(delta)),
    {code:'output_truncated'});
  assert.deepEqual(deltas,['Évidence']);
});

test('a provider that rejects the verified thinking toggle receives one compatible retry',async t=>{
  const configured = {...model,model_id:'deepseek/deepseek-v4.1-flash-1214-free',
    base_url:'https://api.tokenrouter.com/v1'};
  const calls = [];
  t.mock.method(globalThis,'fetch',async (_url,request)=>{
    const body = JSON.parse(request.body);
    calls.push(body);
    return calls.length===1 ? Response.json({error:{code:'unsupported_parameter',param:'thinking'}},{status:400}) :
      Response.json({choices:[{message:{content:'{"operations":[],"summary":"Fine"}'}}]});
  });
  const ctx = {env:{},trace:()=>{}};
  await complete(ctx,configured,'JSON plan',messages,null,undefined,{strategy:'json_object'});
  assert.deepEqual(calls[0].thinking,{type:'disabled'});
  assert.equal('thinking' in calls[1],false);
  assert.deepEqual(calls[1].response_format,{type:'json_object'});
  assert.equal(calls.length,2);
});

test('auxiliary vision stays off without a budget and accepts only configured Workers AI models', async () => {
  const {modelProfile, visionModel, mistralVisionModel} = await import('./src/model-capabilities.js');
  const env = {AI:{}, WORKSPACES:{}};
  const system = {...model, capabilities:['streaming','code','agent_tools']};
  assert.equal(modelProfile({...env, FREE_VISION_MODEL:mistralVisionModel},system).image.mode,'unavailable');
  assert.equal(modelProfile({...env, FREE_VISION_DAILY_IMAGES:'3'},system).image.model,visionModel);
  const alternate = {...env, FREE_VISION_DAILY_IMAGES:'3', FREE_VISION_MODEL:mistralVisionModel};
  assert.equal(modelProfile(alternate,system).image.model,mistralVisionModel);
  assert.equal(modelProfile({...alternate, FREE_VISION_MODEL:'unverified-model'},system).image.mode,'unavailable');
  assert.equal(modelProfile(alternate,{...system,is_system:false}).image.mode,'unavailable');
});

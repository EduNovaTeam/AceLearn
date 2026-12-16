// Deterministic OpenAI-compatible model stand-in for the browser acceptance tests (http://127.0.0.1:4010/v1).
// The reply is chosen by keywords in the latest user turn; /state, /reset, /feedback and /explanation?mode= let a
// test inspect requests and steer timing.
import { createServer } from 'node:http';
const state = { requests: [], aborted: 0, completed: 0, feedback: false, explanationMode: '', translationMode: '' };
createServer(async (req, res) => {
  if (req.url === '/state') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(state)); return; }
  if (req.url === '/reset') { state.requests = []; state.aborted = 0; state.completed = 0; state.feedback = false; state.explanationMode = ''; state.translationMode = ''; res.end('ok'); return; }
  if (req.url === '/feedback') { state.feedback = true; res.end('ok'); return; }
  if (req.url.startsWith('/explanation?')) { state.explanationMode = new URL(req.url, 'http://127.0.0.1:4010').searchParams.get('mode') ?? ''; res.end('ok'); return; }
  if (req.url.startsWith('/translation?')) { state.translationMode = new URL(req.url, 'http://127.0.0.1:4010').searchParams.get('mode') ?? ''; res.end('ok'); return; }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.statusCode = 404; res.end(); return; }
  let body = ''; for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body); state.requests.push(payload);
  // Latest user turn: [text, image] parts, or plain text when images are disabled. Only its text decides the reply.
  // In the second step of the question tool loop the last message is the tool result; the user turn precedes it.
  const lastUser = [...payload.messages].reverse().find(message => message.role === 'user');
  const last = lastUser?.content ?? '';
  const userTurn = typeof last === 'string' ? last : last.filter(part => part.type === 'text').map(part => part.text).join('\n');
  const input = userTurn.trimEnd().endsWith('讲解本页') && state.explanationMode ? state.explanationMode : userTurn;
  // 「一键翻译」: the system prompt names the engine; each block becomes 「【译】原文」.
  const system = payload.messages.find(message => message.role === 'system')?.content ?? '';
  if (typeof system === 'string' && system.includes('课件翻译引擎')) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const { blocks } = JSON.parse(userTurn);
    const reply = JSON.stringify({ translations: blocks.filter(block => state.translationMode !== 'partial' || block.text.startsWith('Lesson ')).map(block => ({ id: block.id, status: 'translated', text: `【译】${block.text}` })) });
    res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    state.completed++;
    res.end();
    return;
  }
  const offered = new Set((payload.tools ?? []).map(tool => tool.function?.name));
  const toolStep = payload.messages.at(-1)?.role !== 'tool';
  // 「记住偏好」/「记住进度」: on the first step, call profile_remember / memory_save when that tool is offered.
  // 「读取前后页」: think, then call read_pages for pages 1 and 3 (slowly, so the running call can be seen).
  const memoryCall = !toolStep ? null
    : input.includes('记住偏好') && offered.has('profile_remember')
      ? { name: 'profile_remember', arguments: { fact_type: 'example_preference', content: '用户希望讲解时多举生活中的例子', confidence: 0.9 } }
      : input.includes('记住进度') && offered.has('memory_save')
        ? { name: 'memory_save', arguments: { summary: input.split('记住进度：').at(-1).trim(), tags: ['当前进度'] } }
        : input.includes('读取前后页') && offered.has('read_pages')
          ? { name: 'read_pages', arguments: { pages: [1, 3] }, thought: '需要对照前后页的定义。' }
          : null;
  if (memoryCall) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    if (memoryCall.thought) {
      res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: { reasoning_content: memoryCall.thought }, finish_reason: null }] })}\n\n`);
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    const call = { index: 0, id: `call_${state.requests.length}`, type: 'function', function: { name: memoryCall.name, arguments: JSON.stringify(memoryCall.arguments) } };
    res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    state.completed++;
    res.end();
    return;
  }
  // The answer after 「读取前后页」 waits a moment so the finished call is visible before the text starts.
  if (!toolStep && input.includes('读取前后页')) await new Promise(resolve => setTimeout(resolve, 1200));
  if (input.includes('失败')) { res.statusCode = 500; res.end(JSON.stringify({ error: { message: 'test failure' } })); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  let done = false;
  res.on('close', () => { if (!done) state.aborted++; });
  function chunk(content, finishReason = null) {
    res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: { content }, finish_reason: finishReason }] })}\n\n`);
  }
  if (input.includes('分段续写') || input.includes('连续截断') || input.startsWith('请紧接上文继续写')) {
    const continuation = input.startsWith('请紧接上文继续写');
    const limited = JSON.stringify(payload.messages).includes('连续截断');
    chunk(continuation ? '乙段' : '甲段');
    chunk('', !continuation || limited ? 'length' : 'stop');
    done = true;
    state.completed++;
    res.end('data: [DONE]\n\n');
    return;
  }
  const slow = input.includes('慢速'), wait = input.includes('等待'), feedback = state.feedback;
  const splitMath = input.includes('分段公式');
  const mathOnly = input.includes('仅公式');
  const parts = input.includes('替换讲解') ? ['新的完整讲解：这是替换后的版本。'] : mathOnly ? ['$', '\\frac{x', '}{2}', '$'] : input.includes('页面链接') ? ['回到 [[p:2]] 的定义，', '再对照 [[p:9]]。'] : input.includes('滚动回答') ? Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 段：${'阅读内容。'.repeat(70)}\n\n`) : splitMath ? ['先说明原理。\n\n', '$', '\\frac{x', '}{2}', '$', '\n\n公式之后继续说明。\n\n', '\\[\\sqrt{'] : slow ? Array.from({ length: 30 }, (_, i) => `部分回答 ${i + 1}。`) : ['本页主题：理解公式与图表。\n\n', '关键内容：\\(x^2+y^2\\)。\n\n\\[\nE=\\int_{-\\infty}^{\\infty}|x(t)|^2\\,dt\n\\]\n\n', '简要总结：结合原文继续提问。'];
  if (input.includes('附上代码示例')) parts.push('\n\n```js\nconst answer = 42;\n```');
  if (wait || feedback) await new Promise(resolve => setTimeout(resolve, input.includes('等待动画') ? 6500 : wait ? 1800 : 900));
  // 「展示思考」: stream thinking (reasoning_content, as DeepSeek-style APIs do) before the answer text.
  if (input.includes('展示思考')) {
    for (const thought of ['先看本页标题与图表，', '再确认公式 $x^2+y^2$ 的含义。']) {
      res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-vision', choices: [{ index: 0, delta: { reasoning_content: thought }, finish_reason: null }] })}\n\n`);
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }
  for (const part of parts) {
    if (res.destroyed) return;
    chunk(part); await new Promise(resolve => setTimeout(resolve, slow ? 350 : feedback ? 800 : 120));
    if (input.includes('断流')) { res.destroy(); return; }
  }
  // Keep the incomplete-math stream live while the test captures the frame
  // and clicks stop; screenshot/font timing must not race a 800ms finish.
  if (splitMath) await new Promise(resolve => setTimeout(resolve, 2000));
  if (res.destroyed) return;
  chunk('', 'stop'); res.write('data: [DONE]\n\n'); done = true; state.completed++; res.end();
}).listen(4010, '127.0.0.1');

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { inspectImages, verify } = require('../lib')

const config = {
  apiKey: 'model-key',
  model: 'test-model',
  searchProvider: 'tavily',
  searchKey: 'search-key',
  maxToolRounds: 1,
  timeout: 1000,
}

const response = data => ({ ok: true, json: async () => data })
const result = { title: '证据', url: 'https://example.org', content: '摘要' }

test('OpenAI uses the official default endpoint and retains custom gateway requests', async t => {
  const completions = []
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.includes('tavily')) return response({ results: [result] })
    assert.equal(options.headers.Authorization, 'Bearer model-key')
    completions.push([url, JSON.parse(options.body)])
    return response({ choices: [{ message: { content: '核查结果' } }] })
  })
  assert.equal(await verify('待核查事实', config), '核查结果')
  assert.equal(await verify('待核查事实', { ...config, endpoint: 'https://example.org/v1/' }), '核查结果')
  assert.equal(completions[0][0], 'https://api.openai.com/v1/chat/completions')
  assert.equal(completions[0][1].max_completion_tokens, 3000)
  assert.equal(completions[1][0], 'https://example.org/v1/chat/completions')
  assert.equal(completions[1][1].max_tokens, 3000)
})

test('Anthropic Messages requests replay tool use and return the combined answer', async t => {
  const requests = []
  const queries = []
  const toolUse = [
    { type: 'text', text: '我会查两项证据' },
    { type: 'tool_use', id: 'toolu_a', name: 'websearch', input: { query: '补充线索一' } },
    { type: 'tool_use', id: 'toolu_b', name: 'websearch', input: { query: '补充线索二' } },
  ]
  t.mock.method(global, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    if (url.includes('tavily')) {
      queries.push(body.query)
      return response({ results: [result] })
    }
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    assert.equal(options.headers['x-api-key'], 'model-key')
    assert.equal(options.headers['anthropic-version'], '2023-06-01')
    requests.push(body)
    return requests.length === 1 ? response({ content: toolUse }) : response({ content: [
      { type: 'text', text: '核查结论' },
      { type: 'text', text: '证据不足' },
    ] })
  })
  const answer = await verify('待核查事实', { ...config, apiType: 'anthropic' })
  assert.match(answer, /^核查结论\s*证据不足$/)
  assert.deepEqual(queries, ['待核查事实', '补充线索一', '补充线索二'])
  const [first, final] = requests
  assert.match(first.system, /你是事实核查助手/)
  assert.ok(first.messages.every(message => message.role !== 'system' && message.role !== 'tool'))
  assert.equal(first.tools[0].name, 'websearch')
  assert.equal(first.tools[0].input_schema.properties.query.type, 'string')
  assert.deepEqual(final.messages.at(-2), { role: 'assistant', content: toolUse })
  const toolResults = final.messages.at(-1)
  assert.equal(toolResults.role, 'user')
  assert.deepEqual(toolResults.content.map(block => [block.type, block.tool_use_id]), [
    ['tool_result', 'toolu_a'],
    ['tool_result', 'toolu_b'],
  ])
  assert.match(JSON.stringify(toolResults.content), /摘要/)
})

test('Anthropic can look up a forwarded claim without forcing the tool API', async t => {
  let modelRequests = 0
  t.mock.method(global, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    if (url.includes('tavily')) {
      assert.equal(body.query, '停课通知')
      return response({ results: [result] })
    }
    if (++modelRequests === 1) {
      assert.deepEqual(body.tool_choice, { type: 'auto', disable_parallel_tool_use: true })
      assert.match(body.system, /调用 websearch/)
      return response({ content: [
        { type: 'tool_use', id: 'toolu_forward', name: 'websearch', input: { query: '停课通知' } },
      ] })
    }
    assert.equal(body.tool_choice.type, 'none')
    return response({ content: [{ type: 'text', text: '核查结果' }] })
  })
  const answer = await verify('请查停课', {
    ...config, apiType: 'anthropic', maxToolRounds: 0,
  }, undefined, [], '甲：群里在传明天停课。')
  assert.equal(answer, '核查结果')
  assert.equal(modelRequests, 2)
})

test('Gemini replays signed function-call parts and associates each response with its call', async t => {
  const requests = []
  const queries = []
  const toolTurn = { role: 'model', parts: [
    { text: '内部推理', thought: true },
    { functionCall: { id: 'call_1', name: 'websearch', args: { query: '核验日期' } }, thoughtSignature: 'signed-part' },
    { functionCall: { id: 'call_2', name: 'websearch', args: { query: '核验地点' } } },
  ] }
  t.mock.method(global, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    if (url.includes('tavily')) {
      queries.push(body.query)
      return response({ results: [result] })
    }
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent')
    assert.equal(options.headers['x-goog-api-key'], 'model-key')
    requests.push(body)
    return response({ candidates: [{ content: requests.length === 1 ? toolTurn : { role: 'model', parts: [
      { text: '内部推理', thought: true },
      { text: '核查结果' },
    ] } }] })
  })
  assert.equal(await verify('待核查事实', { ...config, apiType: 'gemini', model: 'models/test-model' }), '核查结果')
  assert.deepEqual(queries, ['待核查事实', '核验日期', '核验地点'])
  const [first, final] = requests
  assert.ok(first.contents.every(content => content.role === 'user'))
  assert.match(JSON.stringify(first.contents), /摘要/)
  assert.equal(first.tools[0].functionDeclarations[0].name, 'websearch')
  assert.deepEqual(final.contents.at(-2), toolTurn)
  const toolResults = final.contents.at(-1)
  assert.equal(toolResults.role, 'user')
  assert.deepEqual(toolResults.parts.map(part => [part.functionResponse.name, part.functionResponse.id]), [
    ['websearch', 'call_1'],
    ['websearch', 'call_2'],
  ])
  assert.match(JSON.stringify(toolResults.parts), /摘要/)
})

test('Anthropic and Gemini send inline images using their native vision formats', async t => {
  const png = 'iVBORw0KGgoA'
  const observations = { observations: '图片包含文字', query: '核查词' }
  t.mock.method(global, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    const text = JSON.stringify(observations)
    if (url.endsWith('/messages')) {
      assert.equal(body.model, 'vision-test')
      assert.deepEqual(body.messages[0].content[1], {
        type: 'image', source: { type: 'base64', media_type: 'image/png', data: png },
      })
      return response({ content: [{ type: 'text', text }] })
    }
    assert.match(url, /\/models\/vision-test:generateContent$/)
    assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: 'image/png', data: png } })
    return response({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] })
  })
  for (const apiType of ['anthropic', 'gemini']) {
    const result = await inspectImages('', [`data:image/png;base64,${png}`], {
      ...config, apiType, visionModel: 'vision-test',
    }, AbortSignal.timeout(1000))
    assert.deepEqual(result, observations)
  }
})

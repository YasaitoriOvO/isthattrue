const { test } = require('node:test')
const assert = require('node:assert/strict')
const { verify } = require('../lib')

test('search without model tools sends ordinary evidence messages', async () => {
  const original = global.fetch
  const requests = []
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    requests.push(body)
    const data = url.includes('tavily')
      ? { results: [{ title: '通知', content: '检索证据' }] }
      : { choices: [{ message: { content: '核查结论' } }] }
    return { ok: true, json: async () => data }
  }
  try {
    const answer = await verify('核查停课日期', {
      endpoint: 'https://example.org/v1', model: 'test', searchProvider: 'tavily',
      useModelTools: false, maxToolRounds: 3, timeout: 1000,
    })
    assert.equal(answer, '核查结论')
    assert.equal(requests.length, 2)
    const [search, completion] = requests
    assert.equal(search.query, '核查停课日期')
    assert.equal('tools' in completion, false)
    assert.equal('tool_choice' in completion, false)
    assert.deepEqual(completion.messages.map(message => message.role), ['system', 'user'])
    assert.match(completion.messages[1].content, /检索证据/)
  } finally { global.fetch = original }
})

test('Gemini can verify forwarded conversations without model tools', async () => {
  const original = global.fetch
  const requests = []
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    requests.push(body)
    if (url.includes('tavily')) {
      return { ok: true, json: async () => ({ results: [{ title: '通知', content: '官方检索证据' }] }) }
    }
    const text = requests.length === 1 ? '{"query":"停课通知 日期"}' : '核查结论'
    return { ok: true, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] }) }
  }
  try {
    const forwardedText = '甲：我的号码是 123456789。\n乙：群里说后天停课。'
    const answer = await verify('查停课日期', {
      apiType: 'gemini', endpoint: 'https://example.org/v1beta', model: 'gemini-test',
      searchProvider: 'tavily', useModelTools: false, timeout: 1000,
    }, undefined, [], forwardedText)
    assert.equal(answer, '核查结论')
    assert.equal(requests.length, 3)
    const [query, search, completion] = requests
    assert.equal(search.query, '停课通知 日期')
    for (const request of [query, completion]) {
      assert.equal('tools' in request, false)
      assert.equal('toolConfig' in request, false)
      assert.deepEqual(request.contents.map(content => content.role), ['user'])
      assert.ok(request.contents[0].parts[0].text.includes(forwardedText))
    }
    assert.match(completion.contents[0].parts[0].text, /官方检索证据/)
  } finally { global.fetch = original }
})

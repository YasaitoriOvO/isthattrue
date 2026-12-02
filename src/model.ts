export type ApiType = 'openai' | 'anthropic' | 'gemini'

const defaultEndpoints: Record<ApiType, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type AssistantMessage = { role: 'assistant'; content?: string | null; tool_calls?: ToolCall[] }
export type ModelMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | AssistantMessage
  | { role: 'tool'; tool_call_id: string; content: string }

type Tool = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
type ToolChoice = 'auto' | 'none' | { type: 'function'; function: { name: string } }
type Completion = {
  model: string
  messages: ModelMessage[]
  max_tokens: number
  tools?: Tool[]
  tool_choice?: ToolChoice
}
type Trace = (message: string) => void
type Request = (url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, trace?: Trace) => Promise<any>
type ModelClient = (input: Completion, signal: AbortSignal, trace?: Trace) => Promise<AssistantMessage | undefined>

function route(base: string, path: string, previousPath = path): string {
  return base.endsWith(previousPath) ? base.slice(0, -previousPath.length) + path : base + path
}

function userParts(content: string | ContentPart[]): ContentPart[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content
}

function inlineImage(url: string) {
  const match = /^data:(image\/[^;]+);base64,(.+)$/i.exec(url)
  if (match) return { mimeType: match[1].toLowerCase(), data: match[2] }
}

function toolCall(id: string, name: string, args: unknown): ToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

type AnthropicBlock = { type: string; text?: string; id?: string; name?: string; input?: unknown; [key: string]: unknown }

function anthropicClient(base: string, apiKey: string, request: Request): ModelClient {
  const history = new WeakMap<AssistantMessage, AnthropicBlock[]>()
  return async ({ model, messages, max_tokens, tools, tool_choice }, signal, trace) => {
    const system: string[] = []
    const turns: { role: 'user' | 'assistant'; content: AnthropicBlock[] }[] = []
    for (const message of messages) {
      if (message.role === 'system') {
        system.push(message.content)
        continue
      }
      let content: AnthropicBlock[]
      if (message.role === 'assistant') {
        const previous = history.get(message)
        if (!previous) throw new Error('Missing Anthropic assistant history')
        content = previous
      } else if (message.role === 'tool') {
        content = [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content }]
      } else {
        content = userParts(message.content).map(part => {
          if (part.type === 'text') return part
          const url = part.image_url.url
          const image = inlineImage(url)
          return { type: 'image', source: image ? { type: 'base64', media_type: image.mimeType, data: image.data } : { type: 'url', url } }
        })
      }
      const role = message.role === 'assistant' ? 'assistant' : 'user'
      const last = turns.at(-1)
      if (last?.role === role) last.content.push(...content)
      else turns.push({ role, content: [...content] })
    }
    const body = {
      model, max_tokens, system: system.join('\n\n'), messages: turns,
      tools: tools?.map(({ function: tool }) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })),
      // Some Claude models reject forced tool use. The prompt requests the only available tool.
      tool_choice: typeof tool_choice === 'object'
        ? { type: 'auto', disable_parallel_tool_use: true }
        : tool_choice && { type: tool_choice },
    }
    const data = await request(route(base, '/messages'), body, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, signal, trace)
    const blocks: AnthropicBlock[] = data.content
    if (!Array.isArray(blocks)) return
    const toolCalls: ToolCall[] = []
    let content = ''
    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string') content += block.text
      if (block.type === 'tool_use') {
        if (typeof block.id !== 'string' || typeof block.name !== 'string') throw new Error('Invalid Anthropic tool call')
        toolCalls.push(toolCall(block.id, block.name, block.input ?? {}))
      }
    }
    const reply: AssistantMessage = { role: 'assistant', content, tool_calls: toolCalls }
    history.set(reply, blocks)
    return reply
  }
}

type GeminiCall = { id?: string; name: string; args?: unknown }
type GeminiPart = { text?: string; thought?: boolean; functionCall?: GeminiCall; [key: string]: unknown }

function geminiClient(base: string, apiKey: string, request: Request): ModelClient {
  const history = new WeakMap<AssistantMessage, GeminiPart[]>()
  let nextCallId = 1
  return async ({ model, messages, max_tokens, tools, tool_choice }, signal, trace) => {
    const system: { text: string }[] = []
    const contents: { role: 'user' | 'model'; parts: GeminiPart[] }[] = []
    const calls = new Map<string, GeminiCall>()
    for (const message of messages) {
      if (message.role === 'system') {
        system.push({ text: message.content })
        continue
      }
      let parts: GeminiPart[]
      if (message.role === 'assistant') {
        const previous = history.get(message)
        if (!previous) throw new Error('Missing Gemini assistant history')
        parts = previous
        const functionCalls = parts.flatMap(part => part.functionCall ? [part.functionCall] : [])
        message.tool_calls?.forEach((call, index) => calls.set(call.id, functionCalls[index]))
      } else if (message.role === 'tool') {
        const call = calls.get(message.tool_call_id)
        if (!call) throw new Error('Missing Gemini function call')
        parts = [{ functionResponse: { id: call.id, name: call.name, response: { results: JSON.parse(message.content) } } }]
      } else {
        parts = userParts(message.content).map(part => {
          if (part.type === 'text') return { text: part.text }
          const image = inlineImage(part.image_url.url)
          if (!image) throw new Error('Gemini 图片需要内联 Base64 数据')
          return { inlineData: image }
        })
      }
      const role = message.role === 'assistant' ? 'model' : 'user'
      const last = contents.at(-1)
      if (last?.role === role) last.parts.push(...parts)
      else contents.push({ role, parts: [...parts] })
    }
    const functionCallingConfig = typeof tool_choice === 'object'
      ? { mode: 'ANY', allowedFunctionNames: [tool_choice.function.name] }
      : tool_choice && { mode: tool_choice === 'none' ? 'NONE' : 'AUTO' }
    const previousPath = base.match(/\/models\/[^/]+:generateContent$/)?.[0]
    const modelName = encodeURIComponent(model.replace(/^models\//, ''))
    const data = await request(route(base, `/models/${modelName}:generateContent`, previousPath), {
      systemInstruction: system.length ? { parts: system } : undefined,
      contents,
      generationConfig: { maxOutputTokens: max_tokens },
      tools: tools?.length ? [{ functionDeclarations: tools.map(({ function: tool }) => ({
        name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters,
      })) }] : undefined,
      toolConfig: functionCallingConfig ? { functionCallingConfig } : undefined,
    }, { 'x-goog-api-key': apiKey }, signal, trace)
    const parts: GeminiPart[] = data.candidates?.[0]?.content?.parts
    if (!Array.isArray(parts)) return
    const toolCalls: ToolCall[] = []
    let content = ''
    for (const part of parts) {
      if (!part.thought && typeof part.text === 'string') content += part.text
      if (part.functionCall) {
        const { id, name, args } = part.functionCall
        if (typeof name !== 'string') throw new Error('Invalid Gemini function call')
        toolCalls.push(toolCall(id ?? `gemini_call_${nextCallId++}`, name, args ?? {}))
      }
    }
    const reply: AssistantMessage = { role: 'assistant', content, tool_calls: toolCalls }
    // Preserve the original parts and their thought signatures across tool rounds.
    history.set(reply, parts)
    return reply
  }
}

export function createModelClient(config: { apiType?: ApiType; endpoint?: string; apiKey: string }, request: Request) {
  const type = config.apiType ?? 'openai'
  const base = (config.endpoint?.trim() || defaultEndpoints[type]).replace(/\/+$/, '')
  if (type === 'anthropic') return { complete: anthropicClient(base, config.apiKey, request) }
  if (type === 'gemini') return { complete: geminiClient(base, config.apiKey, request) }
  const url = route(base, '/chat/completions')
  const complete: ModelClient = async (input, signal, trace) => {
    const { max_tokens, ...options } = input
    const limit = new URL(url).hostname === 'api.openai.com' ? { max_completion_tokens: max_tokens } : { max_tokens }
    const data = await request(url, { ...options, ...limit }, { Authorization: `Bearer ${config.apiKey}` }, signal, trace)
    return data.choices?.[0]?.message
  }
  return { complete }
}

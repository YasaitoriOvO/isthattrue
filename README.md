# @yatori/koishi-plugin-isthattrue

Koishi 4 联网事实核查插件（需要 Node.js >= 22）。支持核查文字、图片和合并聊天记录，回复前自动替换敏感词。

## 用法

@机器人 + 触发词 + 内容，或引用消息后 @机器人 + 触发词：

```text
@机器人 求真 长城能从月球上用肉眼看到
```

- 默认触发词：`是真的吗`、`is that true`、`核验事实`、`求真`
- 支持附带或引用图片、合并转发记录

## 配置

在 Koishi 启用 `isthattrue` 后，通过 `apiType` 选择模型 API 协议。`endpoint` 留空时使用该协议的默认 API 根地址，自建网关可填写对应的版本根地址。

| `apiType` | 协议 | 默认 `endpoint` |
| --- | --- | --- |
| `openai`（默认） | OpenAI Chat Completions，支持兼容网关 | `https://api.openai.com/v1` |
| `anthropic` | Anthropic Messages | `https://api.anthropic.com/v1` |
| `gemini` | Gemini `generateContent` | `https://generativelanguage.googleapis.com/v1beta` |

填写模型 API 密钥 `apiKey` 和模型名 `model`。外部搜索通过 `searchProvider` 选择 `tavily`、`brave` 或 `serper`，并在 `searchKey` 填写对应密钥。

`useModelTools` 默认开启，允许模型调用插件提供的 `websearch` 工具。模型或网关不支持函数调用或强制工具调用时，可关闭该选项。关闭后，插件通过外部服务进行一次检索，并将结果作为文本交给模型核查。处理合并聊天记录时，插件先让模型生成搜索词，仅把搜索词发给外部搜索服务。

### 敏感词库（必填）

在 Koishi 工作目录下创建 `data/text-censor/censor.txt`（可通过 `dictionary` 修改路径）：

- 每行一个敏感词，支持 `#` 或 `//` 注释
- 文件必须存在且非空，否则插件启动失败
- 回复中的命中词会替换为 `*`，修改词库后重启插件生效

### 其他常用项

其余选项可直接在 Koishi 控制台配置：

- **图片核查**默认开启（`imageEnabled`），需模型支持识图，可单独填 `visionModel`。使用 Gemini 时可发送 PNG、JPEG 或 WebP 图片，HTTP(S) 图片由插件下载并以 Base64 发送。
- **回复风格**：`responseStyle` 可选 `detailed`（详细）或 `brief`（简短），`extraPrompt` 可补充要求
- **调试日志**：开启 `debug` 可在日志查看流程与耗时（密钥会自动脱敏）

## 开发

```bash
npm install
npm run build
npm test
```

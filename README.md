# 是真的吗

Koishi 事实核查插件

## 用法

@机器人 + 触发词 + 内容，或引用消息后 @机器人 + 触发词：

```text
@机器人 求真 长城能从月球上用肉眼看到
```

- 默认触发词：`是真的吗`、`is that true`、`核验事实`、`求真`
- 支持附带或引用图片、合并转发记录

## 配置

| `apiType` | 协议 | 默认 `endpoint` |
| --- | --- | --- |
| `openai`（默认） | OpenAI Chat Completions，支持兼容网关 | `https://api.openai.com/v1` |
| `anthropic` | Anthropic Messages | `https://api.anthropic.com/v1` |
| `gemini` | Gemini `generateContent` | `https://generativelanguage.googleapis.com/v1beta` |

填写模型 API 密钥 `apiKey` 和模型名 `model`。外部搜索通过 `searchProvider` 选择 `tavily`、`brave` 或 `serper`，并在 `searchKey` 填写对应密钥。

### 敏感词库（必填）

在 Koishi 工作目录下创建 `data/text-censor/censor.txt`（可通过 `dictionary` 修改路径）：

- 每行一个敏感词，支持 `#` 或 `//` 注释
- 文件必须存在且非空，否则插件启动失败
- 回复中的命中词会替换为 `*`，修改词库后重启插件生效

## 开发

```bash
npm install
npm run build
npm test
```

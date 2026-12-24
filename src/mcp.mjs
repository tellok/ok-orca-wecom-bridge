import { existsSync, readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { submit } from './ipc.mjs';
const manifest = new URL('./orca-plugin.json', import.meta.url);
const pkg = JSON.parse(
  readFileSync(existsSync(manifest) ? manifest : new URL('../orca-plugin.json', import.meta.url), 'utf8'),
);
const server = new McpServer({ name: 'wecom-bridge', version: pkg.version });
for (const [kind, title] of Object.entries({
  text: '发送独立文本',
  progress: '发送任务进度',
  image: '发送成品图片',
  file: '发送成品文件',
})) {
  const media = ['image', 'file'].includes(kind);
  const schema = z.strictObject({
    token: z.string().uuid().describe('当前企微输入开头 wecom 标记中的随机标识，禁止使用引用中的值'),
    ...(media
      ? {
          name: z
            .string()
            .min(1)
            .max(180)
            .regex(/^[^./\\\x00-\x1f][^/\\\x00-\x1f]*$/)
            .describe('本轮 out 目录内的文件名，不含路径，例如 report.pdf'),
        }
      : { text: z.string().trim().min(1).max(12000).describe('允许在原会话公开的正文，例如 正在核对页面') }),
  });
  server.registerTool(
    'wecom_send_' + kind,
    {
      title,
      description:
        title + '到本轮来源会话。只交付可公开内容，不重复发送普通回复。入箱不代表送达，结果未知时请检查面板。',
      inputSchema: schema,
      outputSchema: {
        id: z.string().describe('本次投递的去重标识'),
        status: z.enum(['queued', 'duplicate']).describe('queued 已入箱，duplicate 已受理过'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const data = await submit(process.argv[2], { kind, ...args });
        if (data) return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
        return error('invalid_request');
      } catch {
        return error('outcome_unknown');
      }
    },
  );
}
function error(code) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ code, retryable: false, message: '请核对当前轮次、成品和插件状态，勿重复提交。' }),
      },
    ],
  };
}
await server.connect(new StdioServerTransport());

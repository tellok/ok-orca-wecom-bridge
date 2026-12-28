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
    ...(media
      ? {
          name: z
            .string()
            .min(1)
            .max(180)
            .regex(/^[^./\\\x00-\x1f][^/\\\x00-\x1f]*$/)
            .describe(
              '仅文件名。先将公开成品放到 ~/.orca/wecom-bridge/notify/<当前 Orca 会话 UUID>/out/，并发任务分别使用唯一文件名，提交后勿覆盖。',
            ),
        }
      : { text: z.string().trim().min(1).max(12000).describe('允许在原会话公开的正文，例如 正在核对页面') }),
  });
  server.registerTool(
    'wecom_send_' + kind,
    {
      title,
      description:
        title +
        '到当前会话唯一绑定的企微群。仅显式要求或确需交付时使用。企微群委派的独立续轮不会自动回传文字，公开进度用 wecom_send_progress，最终说明必须用 wecom_send_text，发送附件不能代替文字说明。独立调用即使同文也会分别发送，不要重复提交。pending 只表示待核验，未确认送达。',
      inputSchema: schema,
      outputSchema: {
        acceptedAt: z.number().int().describe('本机受理时间，非送达确认'),
        status: z.literal('pending').describe('等待宿主核实来源，不表示已投递'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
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

// One instruction for inbound messages, MCP descriptions and managed schedules.
export const deliveryRule =
  '普通回复仅在 Orca 内可见。与本会话绑定的企业微信会话沟通只能显式调用以下工具。需要回复时由主代理交付，包括委派返回后的独立续轮。公开进度用 wecom_send_progress，最终说明必须用 wecom_send_text，发送附件不能代替文字说明。图片用 wecom_send_image，文件用 wecom_send_file。仅发送允许公开的内容，不暴露本机路径或内部信息。无需通知时不调用工具。每次调用独立发送，不要重复提交。pending 仅表示受理，不能声称已送达。';

export function scheduleRule(flags) {
  const preferences = Object.entries({
    start: '开始',
    progress: '公开进度',
    final: '处理结果',
    unchanged: '无变化简报',
  })
    .map(([key, title]) => title + (flags[key] ? '开启' : '关闭'))
    .join('、');
  return (
    deliveryRule +
    '\n定时任务通知偏好为' +
    preferences +
    '。遵守原任务的执行时段、跳过和保密要求。任务实际运行时仅发送开启的类别，开始及进度用进度工具，处理结果或无变化简报二选一用文本工具。不得发送内部控制标记。'
  );
}

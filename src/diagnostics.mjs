import { createHash } from 'node:crypto';

import { domains } from './video.mjs';

const stages = new Set([
  'missing_video',
  'missing_url',
  'invalid_url',
  'blocked_domain',
  'unsafe_url',
  'network',
  'http',
  'body',
  'decrypt',
  'size',
  'container',
  'store',
  'preview',
  'tools_missing',
  'ffprobe',
  'invalid_stream',
  'ffmpeg',
  'frames_invalid',
  'frame_write',
  'ready',
]);
const levels = ['debug', 'info', 'warn', 'error', 'off'];
const levelKey = 'diagnosticLevel';
const digest = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);

// Event names are code constants. Never serialize arbitrary SDK, CLI or message objects.
export async function diagnostics(orca) {
  let level = 'info';
  function log(severity, event, fields = {}) {
    if (levels.indexOf(severity) < levels.indexOf(level) || severity === 'off') return;
    try {
      const entry = { level: severity, event };
      for (const field of ['room', 'token', 'message', 'request', 'host']) {
        if (typeof fields[field] === 'string') entry[field === 'token' ? 'trace' : field] = digest(fields[field]);
      }
      for (const field of [
        'status',
        'received',
        'item',
        'ms',
        'pending',
        'rows',
        'turns',
        'outputs',
        'attempt',
        'bytes',
        'frames',
        'delay',
        'code',
      ]) {
        if (Number.isSafeInteger(fields[field])) entry[field] = fields[field];
      }
      if (stages.has(fields.stage)) entry.stage = fields.stage;
      if (domains.includes(fields.domain)) entry.domain = fields.domain;
      if (['mp4', 'mov', 'avi', 'webm'].includes(fields.container)) entry.container = fields.container;
      for (const field of [
        'hasVideo',
        'hasUrl',
        'hasKey',
        'allowed',
        'decrypted',
        'timeout',
        'group',
        'quoted',
        'existing',
        'receipt',
        'video',
        'image',
        'mixed',
      ]) {
        if (typeof fields[field] === 'boolean') entry[field] = fields[field];
      }
      orca.log(JSON.stringify(entry));
    } catch {
      // Diagnostics must never interrupt delivery.
    }
  }
  try {
    const saved = await orca.storage.get(levelKey);
    if (levels.includes(saved)) level = saved;
  } catch {
    log('warn', 'level.read_failed');
  }
  return {
    log,
    get level() {
      return level;
    },
    async configure(value) {
      if (!levels.includes(value)) return { error: '无效的日志等级', logLevel: level };
      await orca.storage.set(levelKey, value);
      level = value;
      return { message: '当前日志等级：' + level, logLevel: level };
    },
  };
}

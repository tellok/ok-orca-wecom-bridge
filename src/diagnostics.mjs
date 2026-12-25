import { createHash } from 'node:crypto';

import { domains } from './video.mjs';

const stages = new Set([
  'missing_video',
  'missing_image',
  'missing_url',
  'invalid_url',
  'blocked_domain',
  'dns',
  'blocked_address',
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
      for (const field of ['room', 'taskId', 'message', 'request', 'host']) {
        if (typeof fields[field] === 'string') entry[field === 'taskId' ? 'trace' : field] = digest(fields[field]);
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
      if (['mp4', 'mov', 'avi', 'webm', 'png', 'jpg', 'gif', 'webp'].includes(fields.container))
        entry.container = fields.container;
      for (const field of [
        'hasVideo',
        'hasImage',
        'hasUrl',
        'hasKey',
        'allowed',
        'publicCdn',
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
  let revision = 0;
  async function refresh() {
    const current = ++revision;
    try {
      const value = await orca.settings.get(levelKey);
      if (current !== revision) return;
      if (levels.includes(value)) level = value;
      else if (value == null) level = 'info';
    } catch {
      log('warn', 'level.read_failed');
    }
  }
  let subscription;
  try {
    subscription = orca.settings.onDidChange(({ key }) => {
      if (key === levelKey) return refresh();
    });
  } catch {
    log('warn', 'level.subscribe_failed');
  }
  try {
    // A manifest default would make an unset value indistinguishable from an explicit info.
    const saved = await orca.settings.get(levelKey);
    if (saved == null && !revision) {
      const legacy = await orca.storage.get(levelKey);
      if (!revision) {
        if (levels.includes(legacy)) level = legacy;
        await orca.settings.set(levelKey, level);
        if (legacy != null) await orca.storage.delete(levelKey);
      }
    } else if (!revision && levels.includes(saved)) {
      level = saved;
    }
  } catch {
    log('warn', 'level.init_failed');
  }
  return {
    log,
    get level() {
      return level;
    },
    dispose() {
      revision++;
      subscription?.dispose();
    },
  };
}

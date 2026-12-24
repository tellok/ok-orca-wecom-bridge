import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFile, rm, stat, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { folder, prompt } from '../src/media.mjs';
import { mediaUrl, downloadVideo, TooLarge, videoLimit } from '../src/video.mjs';
import { acceptsMessage } from '../src/worker.mjs';

const question = { msgtype: 'text', text: { content: '这个操作对吗？' }, from: { userid: 'user' } };
const url = 'https://media.weixin.qq.com/test?private=abc';
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d6d703432', 'hex');
function request(t) {
  const token = randomUUID(),
    dir = dirname(folder(token));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { token, dir };
}
test('直接视频和引用视频都使用各自的临时密钥，原件按输入隔离', async (t) => {
  const { token, dir } = request(t);
  const keys = new Map();
  function video(name) {
    const key = randomBytes(32);
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    const clear = Buffer.concat([mp4, Buffer.from(name)]);
    const pad = 32 - (clear.length % 32);
    const data = Buffer.concat([cipher.update(Buffer.concat([clear, Buffer.alloc(pad, pad)])), cipher.final()]);
    keys.set(url + name, data);
    return { msgtype: 'video', video: { url: url + name, aeskey: key.toString('base64') } };
  }
  const b = { from: question.from, ...video('direct'), quote: video('quote') };
  assert.equal(acceptsMessage(b), true);
  const text = await prompt({}, b, token, {
    video: (m) =>
      downloadVideo(m, async (u, options) => {
        assert.equal(options.redirect, 'error');
        return new Response(keys.get(u));
      }),
    preview: async () => {
      throw Error('没有 FFmpeg');
    },
  });
  assert.match(text, /本次消息[\s\S]*1\.mp4[\s\S]*引用内容[\s\S]*2\.mp4/);
  assert.ok(!text.includes(url) && !text.includes(b.video.aeskey));
  for (const [file, name] of [
    ['1.mp4', 'direct'],
    ['2.mp4', 'quote'],
  ]) {
    const path = join(dir, file);
    assert.deepEqual(await readFile(path), Buffer.concat([mp4, Buffer.from(name)]));
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  assert.deepEqual(await readdir(folder(token)), []);
});
test('引用纯文字、图片、视频及混合内容保留顺序和本次问题', async (t) => {
  const quote = {
    msgtype: 'mixed',
    mixed: { msg_item: [{ text: { content: '原话' } }, { image: { url, aeskey: 'k' } }, { video: { url } }] },
  };
  const ws = {
    downloadFile: async (u, k) => {
      assert.equal(k, 'k');
      return { buffer: Buffer.from('89504e470d0a1a0a', 'hex') };
    },
  };
  for (const q of [quote, ...quote.mixed.msg_item]) {
    const { token } = request(t);
    const text = await prompt(ws, { ...question, quote: q }, token, {
      video: async () => ({ buffer: mp4, ext: 'mp4' }),
      preview: async () => ['预览图'],
    });
    assert.match(text, /这个操作对吗？[\s\S]*引用内容/);
    if (q.text || q.mixed) assert.match(text, /原话/);
    if (q.image || q.mixed) assert.match(text, /\.png/);
    if (q.video || q.mixed) assert.match(text, /\.mp4[\s\S]*预览图/);
    if (q.mixed) assert.match(text, /原话[\s\S]*1\.png[\s\S]*2\.mp4/);
  }
});
test('无效、过期、超限和来源异常均保留问题，隐藏临时链接和密钥', async (t) => {
  for (const bad of ['http://example.qq.com', 'https://qq.com.invalid/', 'https://u@www.qq.com/', 'https://127.0.0.1/'])
    assert.throws(() => mediaUrl(bad));
  for (const response of [
    new Response('bad'),
    new Response('', { status: 403 }),
    new Response('', { headers: { 'content-length': String(videoLimit + 33) } }),
  ]) {
    const { token } = request(t);
    const text = await prompt(
      {},
      { ...question, quote: { msgtype: 'video', video: { url, aeskey: 'private' } } },
      token,
      { video: (m) => downloadVideo(m, async () => response) },
    );
    assert.match(text, /这个操作对吗？[\s\S]*视频(未能读取|超过)/);
    assert.doesNotMatch(text, /private|视频原件/);
  }
  await assert.rejects(
    downloadVideo({ url }, async () => new Response('', { headers: { 'content-length': String(videoLimit + 33) } })),
    TooLarge,
  );
});

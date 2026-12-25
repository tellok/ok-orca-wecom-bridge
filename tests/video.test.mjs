import { imageFixture, png } from './image-fixture.mjs';
import { diagnostics } from '../src/diagnostics.mjs';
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
  const fixture = imageFixture(url);
  const quote = {
    msgtype: 'mixed',
    mixed: { msg_item: [{ text: { content: '原话' } }, { image: fixture.image }, { video: { url } }] },
  };
  for (const q of [quote, ...quote.mixed.msg_item]) {
    const { token } = request(t);
    const text = await prompt({}, { ...question, quote: q }, token, {
      request: fixture.request,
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

test('同一输入逐项定位直接和引用视频故障并隐藏敏感数据', async (t) => {
  const { token } = request(t);
  const entries = [];
  const { log } = await diagnostics({
    settings: { get: () => 'debug', onDidChange: () => ({ dispose() {} }) },
    log: (line) => entries.push(JSON.parse(line)),
  });
  const quote = {
    msgtype: 'mixed',
    mixed: {
      msg_item: [
        { msgtype: 'video' },
        { video: {} },
        { video: { url: 'https://private.invalid/secret' } },
        { video: { url } },
        { video: { url, aeskey: 'private' } },
        { video: { url } },
        { video: { url } },
      ],
    },
  };
  const replies = [
    new Response(mp4),
    new Response(null, { status: 403 }),
    new Response('bad'),
    new Response('bad'),
    new Error('private'),
  ];
  const text = await prompt({}, { ...question, video: { url }, quote }, token, {
    log,
    request: async () => {
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
    preview: async () => {
      throw Error('private');
    },
  });
  assert.match(text, /这个操作对吗？[\s\S]*视频原件[\s\S]*引用内容/);
  const saved = entries.find((e) => e.event === 'media.saved');
  assert.equal(saved.quoted, false);
  assert.equal(saved.container, 'mp4');
  assert.equal(saved.received, mp4.length);
  assert.equal(saved.domain, 'qq.com');
  assert.equal(saved.allowed, true);
  assert.equal(saved.decrypted, false);
  assert.equal(entries.find((e) => e.event === 'media.preview').frames, 0);
  const failures = entries.filter((e) => e.event === 'media.failed');
  assert.deepEqual(
    failures.map((e) => e.stage),
    ['missing_video', 'missing_url', 'blocked_domain', 'http', 'decrypt', 'container', 'network'],
  );
  assert.ok(failures.every((e, i) => e.quoted && e.item === i + 2 && e.trace === saved.trace));
  assert.equal(failures[0].hasVideo, false);
  assert.equal(failures[1].hasUrl, false);
  assert.equal(failures[2].allowed, false);
  assert.match(failures[2].host, /^[a-f0-9]{12}$/);
  assert.equal(failures[3].status, 403);
  assert.equal(failures[4].hasKey, true);
  assert.equal(failures[5].received, 3);
  assert.equal(replies.length, 0);
  assert.doesNotMatch(JSON.stringify(entries), /private|secret|weixin|这个操作|\.mp4/);
  assert.ok(!JSON.stringify(entries).includes(token));
});

test('额外视频来源固定已检查的公网地址并解密，拒绝跳转和非公网结果', async () => {
  const { Readable } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const key = randomBytes(32);
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  const encrypted = Buffer.concat([cipher.update(mp4), cipher.final()]);
  const media = { url: 'https://cdn.example/video?private=abc', aeskey: key.toString('base64').replace(/=$/, '') };
  let rows = [{ address: '1.1.1.1' }],
    status = 200,
    connections = 0;
  const transport = {
    resolve(host, opts, done) {
      assert.equal(host, 'cdn.example');
      assert.deepEqual(opts, { family: 4, all: true });
      done(null, rows);
    },
    connect(target, opts, accept) {
      assert.equal(target, media.url);
      assert.equal(opts.agent, false);
      assert.equal(opts.rejectUnauthorized, true);
      const req = new EventEmitter();
      opts.lookup(new URL(target).hostname, {}, (error, address, family) => {
        if (error) return queueMicrotask(() => req.emit('error', error));
        assert.equal(address, '1.1.1.1');
        assert.equal(family, 4);
        connections++;
        const res = Readable.from([encrypted]);
        res.statusCode = status;
        res.headers = { location: 'https://localhost/' };
        accept(res);
      });
      return req;
    },
  };
  const trace = { quoted: true };
  const run = () => downloadVideo(media, assert.fail, trace, transport);
  assert.deepEqual((await run()).buffer, mp4);
  assert.equal(trace.publicCdn, true);
  status = 302;
  await assert.rejects(run(), /下载失败/);
  assert.equal(trace.status, 302);
  for (const address of ['127.0.0.1', '169.254.169.254', '192.168.1.1', '100.64.0.1', '::1', '198.18.1.1']) {
    rows = [rows[0], { address }];
    await assert.rejects(run(), /异常媒体地址/);
    assert.equal(trace.stage, 'blocked_address');
  }
  assert.equal(connections, 2);
});

test('额外来源拒绝无密钥地址、缺失或畸形密钥和不安全视频地址', async () => {
  const url = 'https://cdn.example/file';
  assert.throws(() => mediaUrl(url));
  for (const aeskey of [undefined, 'bad'])
    await assert.rejects(downloadVideo({ url, aeskey }, assert.fail), /异常媒体来源/);
  const aeskey = randomBytes(32).toString('base64');
  for (const target of [
    'https://127.1',
    'https://[::1]',
    'https://user@cdn.example',
    'https://cdn.example:8080',
    'http://cdn.example',
  ])
    await assert.rejects(downloadVideo({ url: target, aeskey }, assert.fail), /异常媒体来源/);
});

test('直发和引用图片分别解密，额外公网来源固定地址且日志脱敏', async (t) => {
  const { Readable } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const { token, dir } = request(t),
    direct = imageFixture(url),
    quote = imageFixture('https://cdn.example/img?private=abc');
  const entries = [];
  const { log } = await diagnostics({
    settings: { get: () => 'debug', onDidChange: () => ({ dispose() {} }) },
    log: (line) => entries.push(JSON.parse(line)),
  });
  const transport = {
    resolve(host, opts, done) {
      assert.equal(host, 'cdn.example');
      done(null, [{ address: '1.1.1.1' }]);
    },
    connect(target, opts, accept) {
      assert.equal(target, quote.image.url);
      assert.equal(opts.rejectUnauthorized, true);
      opts.lookup('cdn.example', {}, (err, address) => {
        assert.ifError(err);
        assert.equal(address, '1.1.1.1');
        accept(Object.assign(Readable.from([quote.data]), { statusCode: 200, headers: {} }));
      });
      return new EventEmitter();
    },
  };
  const text = await prompt(
    {},
    { ...question, image: direct.image, quote: { msgtype: 'image', image: quote.image } },
    token,
    { log, transport, request: direct.request },
  );
  assert.match(text, /1\.png[\s\S]*引用内容[\s\S]*2\.png/);
  for (const name of ['1.png', '2.png']) assert.deepEqual(await readFile(join(dir, name)), png);
  const saved = entries.filter((e) => e.event === 'media.saved');
  assert.deepEqual(
    saved.map((e) => [e.quoted, e.allowed, e.decrypted, e.container, e.received, e.status]),
    [
      [false, true, true, 'png', 32, 200],
      [true, false, true, 'png', 32, 200],
    ],
  );
  assert.ok(saved[1].publicCdn && saved[1].hasImage && saved[1].hasKey && saved[1].hasUrl);
  for (const secret of [token, dir, 'cdn.example', 'private', direct.image.aeskey, quote.image.aeskey])
    assert.ok(!JSON.stringify(entries).includes(secret));
});

test('引用混合图片逐项定位失败并继续处理后续附件', async (t) => {
  const { token } = request(t),
    entries = [];
  const { log } = await diagnostics({
    settings: { get: () => 'debug', onDidChange: () => ({ dispose() {} }) },
    log: (line) => entries.push(JSON.parse(line)),
  });
  const replies = [
    new Response('', { status: 403 }),
    new Response('bad'),
    new Response('bad'),
    new Response(Buffer.alloc(10 * 1024 * 1024 + 33)),
    new Response(png),
  ];
  const quote = {
    mixed: {
      msg_item: [
        { msgtype: 'image' },
        { image: {} },
        { image: { url: 'https://cdn.example/x' } },
        { image: { url } },
        { image: { url, aeskey: 'bad' } },
        { image: { url } },
        { image: { url } },
        { image: { url } },
      ],
    },
  };
  const text = await prompt({}, { ...question, quote }, token, {
    log,
    request: async () => replies.shift(),
    transport: { connect: assert.fail },
  });
  assert.match(text, /这个操作对吗？[\s\S]*超过 10 MiB 上限[\s\S]*请读取图片 .*1\.png/);
  const results = entries.filter((e) => e.event !== 'media.start');
  assert.deepEqual(
    results.map((e) => e.stage),
    ['missing_image', 'missing_url', 'blocked_domain', 'http', 'decrypt', 'container', 'size', 'store'],
  );
  assert.ok(results.every((e, i) => e.item === i + 1 && e.quoted && e.image));
  assert.equal(results[6].event, 'media.large');
  assert.equal(results[7].event, 'media.saved');
  assert.equal(replies.length, 0);
});

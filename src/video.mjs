import { lookup } from 'node:dns';
import { get } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { Readable } from 'node:stream';
import { decryptFile } from '@wecom/aibot-node-sdk';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, writeFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';

const run = promisify(execFile);
export const videoLimit = 100 * 1024 * 1024;
export const domains = Object.freeze(['qq.com', 'weixin.work', 'wecom.work', 'qpic.cn']);
function source(raw, report, key) {
  report.stage =
    report.hasVideo === false
      ? 'missing_video'
      : report.hasImage === false
        ? 'missing_image'
        : !raw
          ? 'missing_url'
          : 'invalid_url';
  const url = new URL(raw);
  report.host = url.hostname;
  report.domain = domains.find((d) => url.hostname === d || url.hostname.endsWith('.' + d));
  report.allowed = !!report.domain;
  report.stage = !report.allowed ? 'blocked_domain' : 'unsafe_url';
  if (!report.allowed) {
    if (
      typeof key !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=?$/.test(key) ||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname) ||
      /\.(?:localhost|local|internal|invalid)$/.test(url.hostname)
    )
      throw Error('异常媒体来源');
    report.publicCdn = true;
    report.stage = 'unsafe_url';
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw Error('异常媒体来源');
  report.stage = 'network';
  return url.href;
}
export function mediaUrl(raw, report = {}) {
  return source(raw, report);
}

const special = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
]) {
  const [address, prefix] = range.split('/');
  special.addSubnet(address, Number(prefix));
}

// Resolve inside the socket lookup so there is no second resolution between checking and connecting.
function publicMedia(url, signal, report, { resolve = lookup, connect = get } = {}) {
  return new Promise((accept, reject) => {
    report.stage = 'dns';
    connect(
      url,
      {
        signal,
        agent: false,
        family: 4,
        rejectUnauthorized: true,
        lookup(host, options, done) {
          resolve(host, { family: 4, all: true }, (error, rows) => {
            if (error) return done(error);
            if (!rows.length || rows.some(({ address }) => !isIPv4(address) || special.check(address))) {
              report.stage = 'blocked_address';
              return done(Error('异常媒体地址'));
            }
            report.stage = 'network';
            done(null, rows[0].address, 4);
          });
        },
      },
      (res) => {
        const status = res.statusCode;
        const ok = status >= 200 && status < 300;
        if (!ok) res.destroy();
        accept({
          status,
          ok,
          headers: { get: (name) => res.headers[name] },
          body: ok
            ? Readable.toWeb(res, { strategy: { highWaterMark: 65536, size: (chunk) => chunk.byteLength } })
            : null,
        });
      },
    ).once('error', (error) => reject(signal.aborted ? signal.reason : error));
  });
}
export class TooLarge extends Error {}
export async function downloadMedia(media, limit, request = fetch, report = {}, transport) {
  // Limit the ciphertext before buffering it. The SDK strips up to 32 padding bytes.
  const url = source(media?.url, report, media?.aeskey);
  const signal = AbortSignal.timeout(90000);
  const response = !report.allowed
    ? await publicMedia(url, signal, report, transport)
    : await request(url, { signal, redirect: 'error' });
  report.status = response.status;
  report.received = 0;
  report.stage = response.ok ? 'body' : 'http';
  if (!response.ok || !response.body) throw Error('媒体下载失败');
  if (Number(response.headers.get('content-length')) > limit + 32) {
    report.stage = 'size';
    await response.body.cancel();
    throw new TooLarge();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    report.received = size;
    if (size > limit + 32) {
      report.stage = 'size';
      throw new TooLarge();
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks, size);
  report.stage = 'decrypt';
  const buffer = media.aeskey ? decryptFile(raw, media.aeskey) : raw;
  report.decrypted = !!media.aeskey;
  report.stage = 'size';
  if (buffer.length > limit) throw new TooLarge();
  return buffer;
}
export async function downloadVideo(media, request, report = {}, transport) {
  const buffer = await downloadMedia(media, videoLimit, request, report, transport);
  report.stage = 'container';
  report.container = videoFormat(buffer);
  return { buffer, ext: report.container };
}
function videoFormat(buf) {
  if (buf.length >= 16 && buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    if (brand === 'qt  ') return 'mov';
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV|hvc1|hev1)/.test(brand)) return 'mp4';
  }
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'AVI ')
    return 'avi';
  if (buf.length > 12 && buf.readUInt32BE(0) === 0x1a45dfa3 && buf.subarray(0, 256).includes('webm')) return 'webm';
  throw Error('无法识别视频容器');
}
export async function previews(
  path,
  store = (path, data) => writeFile(path, data, { mode: 0o600, flag: 'wx' }),
  report = {},
) {
  report.stage = 'tools_missing';
  const dir = dirname(path),
    prefix = basename(path) + '-frame-';
  const options = { timeout: 15000, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' };
  const input = ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,avi'];
  for (const bin of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    try {
      await access(join(bin, 'ffprobe'));
      await access(join(bin, 'ffmpeg'));
    } catch {
      continue;
    }
    report.stage = 'ffprobe';
    const { stdout } = await run(
      join(bin, 'ffprobe'),
      [...input, '-select_streams', 'V:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', path],
      options,
    );
    const info = JSON.parse(stdout),
      stream = info.streams?.[0],
      seconds = Number(info.format?.duration);
    report.stage = 'invalid_stream';
    if (!stream || !(seconds > 0 && seconds <= 86400) || !(stream.width * stream.height <= 33554432)) return [];
    report.stage = 'ffmpeg';
    const { stdout: pngs } = await run(
      join(bin, 'ffmpeg'),
      [
        '-nostdin',
        ...input,
        '-threads',
        '2',
        '-i',
        path,
        '-map',
        '0:V:0',
        '-an',
        '-sn',
        '-dn',
        '-vf',
        'fps=' + Math.min(2, 6 / seconds) + ':start_time=0:round=up,scale=640:640:force_original_aspect_ratio=decrease',
        '-frames:v',
        '6',
        '-threads',
        '1',
        '-c:v',
        'png',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      { ...options, encoding: 'buffer', maxBuffer: 12 * 1024 * 1024 },
    );
    // Split complete PNGs in memory so the cache can admit each frame before disk I/O.
    report.stage = 'frames_invalid';
    const frames = [];
    let start = 0;
    while (start < pngs.length && frames.length < 6) {
      if (pngs.subarray(start, start + 8).toString('hex') !== '89504e470d0a1a0a') break;
      let end = start + 8;
      while (end + 12 <= pngs.length) {
        const final = pngs.toString('ascii', end + 4, end + 8) === 'IEND';
        end += 12 + pngs.readUInt32BE(end);
        if (end > pngs.length) return frames;
        if (final) {
          const name = join(dir, prefix + String(frames.length + 1).padStart(2, '0') + '.png');
          try {
            await store(name, pngs.subarray(start, end));
          } catch {
            report.stage = 'frame_write';
            return frames;
          }
          frames.push(name);
          start = end;
          break;
        }
      }
      if (start !== end) return frames;
    }
    if (frames.length && start === pngs.length) report.stage = 'ready';
    return frames;
  }
  return [];
}

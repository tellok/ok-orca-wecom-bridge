import { decryptFile } from '@wecom/aibot-node-sdk';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, readdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';

const run = promisify(execFile);
export const videoLimit = 100 * 1024 * 1024;
export function mediaUrl(raw) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(qq\.com|weixin\.work|wecom\.work|qpic\.cn)$/.test(url.hostname)
  )
    throw Error('异常媒体来源');
  return url.href;
}
export class TooLarge extends Error {}
export async function downloadVideo(media, request = fetch) {
  // Limit the ciphertext before buffering it. The SDK strips up to 32 padding bytes.
  const response = await request(mediaUrl(media.url), { signal: AbortSignal.timeout(90000), redirect: 'error' });
  if (!response.ok || !response.body) throw Error('视频下载失败');
  if (Number(response.headers.get('content-length')) > videoLimit + 32) {
    await response.body.cancel();
    throw new TooLarge();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > videoLimit + 32) throw new TooLarge();
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks, size);
  const buffer = media.aeskey ? decryptFile(raw, media.aeskey) : raw;
  if (buffer.length > videoLimit) throw new TooLarge();
  return { buffer, ext: videoFormat(buffer) };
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
export async function previews(path) {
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
    const { stdout } = await run(
      join(bin, 'ffprobe'),
      [...input, '-select_streams', 'V:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', path],
      options,
    );
    const info = JSON.parse(stdout),
      stream = info.streams?.[0],
      seconds = Number(info.format?.duration);
    if (!stream || !(seconds > 0 && seconds <= 86400) || !(stream.width * stream.height <= 33554432)) return [];
    await run(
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
        '-n',
        join(dir, prefix + '%02d.jpg'),
      ],
      options,
    );
    return (await readdir(dir))
      .filter((n) => n.startsWith(prefix) && n.endsWith('.jpg'))
      .sort()
      .map((n) => join(dir, n));
  }
  return [];
}

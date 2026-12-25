import { createCipheriv, randomBytes } from 'node:crypto';
export const png = Buffer.from('89504e470d0a1a0a', 'hex');
export function imageFixture(url) {
  const key = randomBytes(32);
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const data = Buffer.concat([cipher.update(Buffer.concat([png, Buffer.alloc(24, 24)])), cipher.final()]);
  const image = { url, aeskey: key.toString('base64') };
  return {
    image,
    data,
    request: async (target, options) => {
      if (target !== url || options.redirect !== 'error') throw Error('unexpected request');
      return new Response(data);
    },
  };
}

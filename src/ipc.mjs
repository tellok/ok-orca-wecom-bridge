import { createServer, createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { copyFile, mkdir, chmod, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile } from 'node:fs/promises';
const root = join(homedir(), '.orca', 'wecom-bridge');
export async function installMcp(entry, destination) {
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const name of ['orca-plugin.json', 'mcp.mjs']) {
    await copyFile(new URL(name, entry), join(destination, name));
  }
  return join(destination, 'mcp.mjs');
}

function pointer(bot) {
  if (!/^[a-f0-9-]{36}$/i.test(bot)) throw Error();
  return join(root, bot + '.endpoint');
}
export async function listen(bot, accept) {
  const path = pointer(bot);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  const socket = join(root, randomUUID() + '.sock');
  const server = createServer({ allowHalfOpen: true }, (client) => {
    let data = '';
    client.setTimeout(8000, () => client.destroy()).setEncoding('utf8');
    client.on('error', () => {});
    client.on('data', (s) => {
      data += s;
      if (data.length > 60000) client.destroy();
    });
    client.on('end', async () => {
      try {
        client.end(JSON.stringify(await accept(JSON.parse(data))));
      } catch {
        client.end('null');
      }
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve));
  try {
    await writeFile(path, socket, { mode: 0o600 });
  } catch (e) {
    server.close();
    throw e;
  }
  return () => {
    server.close();
    readFile(path, 'utf8')
      .then((s) => s === socket && rm(path))
      .catch(() => {});
  };
}
export async function submit(bot, item) {
  const path = await readFile(pointer(bot), 'utf8');
  if (!path.startsWith(root + '/') || !/^[a-f0-9-]{36}\.sock$/.test(path.slice(root.length + 1))) throw Error();
  return new Promise((resolve, reject) => {
    let result = '';
    const client = createConnection(path, () => client.end(JSON.stringify(item)));
    client.setEncoding('utf8').setTimeout(10000, () => client.destroy(Error()));
    client
      .on('data', (s) => (result += s))
      .on('error', reject)
      .on('end', () => {
        try {
          resolve(JSON.parse(result));
        } catch {
          reject(Error());
        }
      });
  });
}

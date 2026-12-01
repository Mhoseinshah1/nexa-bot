import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

export async function assertPrivateDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
    throw new Error('Reports require a directory owned by the operator with mode 0700.');
  }
}

export async function readPrivateJson(
  directory: string,
  path: string,
): Promise<{ value: unknown; digest: string }> {
  await assertPrivateDirectory(directory);
  const file = resolve(path);
  if (dirname(file) !== resolve(directory))
    throw new Error('Input must be in the private report directory.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      (info.mode & 0o077) !== 0 ||
      info.uid !== process.getuid?.() ||
      info.size > 128 * 1024 * 1024
    )
      throw new Error('Invalid private report file.');
    const bytes = await handle.readFile();
    return { value: JSON.parse(bytes.toString('utf8')), digest: sha256(bytes) };
  } finally {
    await handle.close();
  }
}

async function writeAtomic(file: string, value: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(value);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}

export async function report(
  directory: string,
  name: string,
  value: object,
  rows: readonly { key: string; outcome: string }[],
): Promise<void> {
  await assertPrivateDirectory(directory);
  const json = JSON.stringify(value, null, 2) + '\n';
  // The key and outcome columns hold only evidenced import IDs and internal enum values.
  const csv =
    'invoice_key,outcome\n' +
    rows
      .map(({ key, outcome }) => `${/^[0-9a-f]{1,15}$/u.test(key) ? key : ''},${outcome}\n`)
      .join('');
  await writeAtomic(join(directory, `${name}.json`), json);
  await writeAtomic(join(directory, `${name}.csv`), csv);
  await writeAtomic(
    join(directory, `${name}.sha256`),
    `${sha256(json)}  ${name}.json\n${sha256(csv)}  ${name}.csv\n`,
  );
  const root = await open(directory, 'r');
  try {
    await root.sync();
  } finally {
    await root.close();
  }
}

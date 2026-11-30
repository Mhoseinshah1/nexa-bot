import type { Redis } from 'ioredis';

const TTL_SECONDS = 15 * 60;
const SWAP = `
  if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
  if ARGV[2] == '' then
    redis.call('DEL', KEYS[1])
  else
    redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  end
  return 1
`;

/** Ephemeral UI state. Claiming a revision prevents two workers from saving it. */
export class TelegramRestrictionDrafts {
  constructor(private readonly redis: Pick<Redis, 'get' | 'eval'>) {}

  read(key: string): Promise<string | null> {
    return this.redis.get(`nexa:telegram:restriction-draft:${key}`);
  }

  async swap(key: string, previous: string | null, next: string | null): Promise<boolean> {
    return (
      (await this.redis.eval(
        SWAP,
        1,
        `nexa:telegram:restriction-draft:${key}`,
        previous ?? '',
        next ?? '',
        TTL_SECONDS,
      )) === 1
    );
  }
}

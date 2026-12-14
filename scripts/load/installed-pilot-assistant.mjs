import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const docker = promisify(execFile);

/** Use the installed runtime image for the assistant in a disposable, loopback-only load fixture. */
export function createInstalledPilotAssistant({ image, env, stubPath }) {
  const name = `nexa-test-pilot-${randomUUID()}`;
  let started = false;
  async function capture(...args) {
    return (await docker('docker', args, { timeout: 30_000 })).stdout.trim();
  }
  return {
    start() {
      assert(!started);
      started = true;
      const fixture = {
        ...env,
        BACKUP_WORK_DIR: '/tmp/pilot-backup',
        ASSISTANT_HEARTBEAT_PATH: '/tmp/nexa-assistant.heartbeat',
        NODE_OPTIONS: '--import=/tmp/support-assistant-stub.mjs',
      };
      // Use the packaged PATH, not the runner's workspace-specific toolchain paths.
      delete fixture.PATH;
      return spawn(
        'docker',
        [
          'run',
          '--name',
          name,
          '--pull',
          'never',
          '--init',
          '--network',
          'host',
          '--memory',
          '1g',
          '--memory-swap',
          '1g',
          '--cgroupns',
          'private',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--mount',
          `type=bind,source=${stubPath},target=/tmp/support-assistant-stub.mjs,readonly`,
          ...Object.keys(fixture)
            .filter((key) => fixture[key] !== undefined)
            .flatMap((key) => ['--env', key]),
          image,
          'node',
          'dist/main.assistant.js',
        ],
        { env: { ...process.env, ...fixture }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    },

    async finish() {
      const sample = await capture(
        'exec',
        name,
        'sh',
        '-ec',
        `
        test -s /tmp/nexa-assistant.heartbeat
        cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.peak
        awk '$1 == "oom" || $1 == "oom_kill" { print $2 }' /sys/fs/cgroup/memory.events
        for process in /proc/[0-9]*; do
          if grep -qa '^node' "$process/comm" 2>/dev/null && grep -qa 'dist/main.assistant.js' "$process/cmdline" 2>/dev/null; then
            awk '$1 == "VmHWM:" { print $2 }' "$process/status"
            exit 0
          fi
        done
        exit 1
      `,
      );
      const [limitBytes, peakBytes, oom, oomKills, peakRssKiB] = sample.split('\n').map(Number);
      assert.equal(limitBytes, 1_073_741_824, 'enforced cgroup cap must be 1 GiB');
      assert(peakBytes > 0 && peakBytes < limitBytes, 'assistant must retain cgroup headroom');
      assert(peakRssKiB > 0, 'assistant kernel RSS high watermark is missing');
      assert.equal(oom, 0);
      assert.equal(oomKills, 0);
      await capture('stop', '--time', '15', name);
      const state = await capture(
        'inspect',
        '--format',
        '{{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}}',
        name,
      );
      assert.equal(
        state,
        '0 false 0',
        'assistant must shut down cleanly without an OOM or restart',
      );
      return { limitBytes, peakBytes, peakRssKiB, oom, oomKills, exitCode: 0, restartCount: 0 };
    },

    async remove() {
      if (started) await capture('rm', '-f', name).catch(() => undefined);
    },
  };
}

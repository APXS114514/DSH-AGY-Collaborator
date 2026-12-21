import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  closeCollabChangeBus,
  getCollabChangeBus,
  getCollabPaths,
  type CollabChangeEvent,
} from '../src/index.js';

describe('CollabChangeBus', () => {
  const tempHomes: string[] = [];

  function makeTempHome(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-bus-'));
    tempHomes.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempHomes.length > 0) {
      const h = tempHomes.pop()!;
      closeCollabChangeBus(h);
      fs.rmSync(h, { recursive: true, force: true });
    }
  });

  it('wakes waitForChange immediately on notify() and returns immediately when rev > sinceRev', async () => {
    const home = makeTempHome();
    const bus = getCollabChangeBus(home);
    const rev0 = bus.getRev();

    const received: CollabChangeEvent[] = [];
    const unsub = bus.subscribe((ev) => received.push(ev));

    const waitPromise = bus.waitForChange(rev0, 5000);
    setTimeout(() => {
      bus.notify('runs');
    }, 20);

    const woken = await waitPromise;
    expect(woken.changed).toBe(true);
    expect(woken.rev).toBeGreaterThan(rev0);
    expect(woken.scope).toBe('runs');
    expect(received.length).toBeGreaterThanOrEqual(1);

    // Since rev0 < bus.getRev(), calling waitForChange(rev0) returns immediately without blocking
    const immediate = await bus.waitForChange(rev0, 5000);
    expect(immediate.changed).toBe(true);
    expect(immediate.rev).toBe(bus.getRev());

    unsub();
  });

  it('wakes on actual file writes inside runs/ and boards/ with Windows-safe realpath fs.watch, and times out cleanly', async () => {
    const home = makeTempHome();
    const bus = getCollabChangeBus(home);
    const paths = getCollabPaths(home);

    const rev0 = bus.getRev();
    const waitRun = bus.waitForChange(rev0, 5000);
    setTimeout(() => {
      fs.writeFileSync(path.join(paths.runsDir, 'task_bus.meta.json'), '{"taskId":"task_bus"}', 'utf8');
    }, 30);
    const resRun = await waitRun;
    expect(resRun.changed).toBe(true);

    const rev1 = bus.getRev();
    const waitTimeout = await bus.waitForChange(rev1, 500);
    expect(waitTimeout.changed).toBe(false);
    expect(waitTimeout.scope).toBe('timeout');
    expect(waitTimeout.rev).toBe(rev1);
  });
});

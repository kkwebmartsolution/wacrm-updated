import { describe, expect, it, vi } from 'vitest';
import { createPresenceHeartbeat } from './presence-heartbeat';

function setup() {
  let time = 10_000;
  const deps = {
    userId: 'member-a',
    sessionUserId: vi.fn(async (): Promise<string | null> => 'member-a'),
    refreshSession: vi.fn(async () => {}),
    send: vi.fn(async (): Promise<{ error: { code?: string; message: string } | null; status: number }> => ({ error: null, status: 204 })),
    currentStatus: () => 'online' as const,
    isOnline: vi.fn(() => true),
    warn: vi.fn(),
    now: () => time,
  };
  return { deps, heartbeat: createPresenceHeartbeat(deps), advance: (ms: number) => { time += ms; } };
}

describe('presence heartbeat recovery', () => {
  it('does not send with a missing or different user session', async () => {
    const { deps, heartbeat, advance } = setup();
    deps.sessionUserId.mockResolvedValue(null);
    await heartbeat.beat();
    advance(30_000);
    deps.sessionUserId.mockResolvedValue('member-b');
    await heartbeat.beat();
    expect(deps.send).not.toHaveBeenCalled();
  });
  it('skips offline requests and resumes when connected', async () => {
    const { deps, heartbeat } = setup();
    deps.isOnline.mockReturnValue(false);
    await heartbeat.beat();
    expect(deps.send).not.toHaveBeenCalled();
    deps.isOnline.mockReturnValue(true);
    await heartbeat.beat();
    expect(deps.send).toHaveBeenCalledWith('online');
  });
  it('prevents overlapping requests and focus-event bursts', async () => {
    const { deps, heartbeat, advance } = setup();
    let resolve!: (id: string) => void;
    deps.sessionUserId.mockImplementation(() => new Promise<string>((done) => { resolve = done; }));
    const first = heartbeat.beat();
    advance(30_000);
    await heartbeat.beat();
    expect(deps.sessionUserId).toHaveBeenCalledTimes(1);
    resolve('member-a');
    await first;
    expect(deps.send).toHaveBeenCalledTimes(1);
  });
  it('refreshes an expired JWT once before retrying', async () => {
    const { deps, heartbeat } = setup();
    deps.send.mockResolvedValueOnce({ status: 401, error: { code: 'PGRST301', message: 'JWT expired' } });
    await heartbeat.beat();
    expect(deps.refreshSession).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(deps.warn).not.toHaveBeenCalled();
  });
  it('backs off repeated RPC failures and warns once', async () => {
    const { deps, heartbeat, advance } = setup();
    deps.send.mockResolvedValue({ status: 404, error: { code: 'PGRST202', message: 'Missing function' } });
    await heartbeat.beat();
    advance(30_000);
    await heartbeat.beat();
    expect(deps.send).toHaveBeenCalledTimes(1);
    advance(30_000);
    await heartbeat.beat();
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('024_member_presence.sql'));
  });
  it('catches network rejections and recovers after backoff without warning on a single blip', async () => {
    const { deps, heartbeat, advance } = setup();
    deps.send.mockRejectedValueOnce(new Error('Failed to fetch'));
    await expect(heartbeat.beat()).resolves.toBeUndefined();
    expect(deps.warn).not.toHaveBeenCalled();
    advance(60_000);
    await heartbeat.beat();
    advance(30_000);
    await heartbeat.beat();
    expect(deps.send).toHaveBeenCalledTimes(3);
  });
  it('warns once when network failures persist across 3 consecutive attempts', async () => {
    const { deps, heartbeat, advance } = setup();
    deps.send.mockRejectedValue(new TypeError('Failed to fetch'));
    await heartbeat.beat();
    advance(60_000);
    await heartbeat.beat();
    expect(deps.warn).not.toHaveBeenCalled();
    advance(120_000);
    await heartbeat.beat();
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to fetch'));
  });
  it('does not send after cleanup while session lookup is pending', async () => {
    const { deps, heartbeat } = setup();
    let resolve!: (id: string) => void;
    deps.sessionUserId.mockImplementation(() => new Promise<string>((done) => { resolve = done; }));
    const pending = heartbeat.beat();
    heartbeat.dispose();
    resolve('member-a');
    await pending;
    expect(deps.send).not.toHaveBeenCalled();
  });
});

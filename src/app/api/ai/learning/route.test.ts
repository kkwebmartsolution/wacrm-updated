import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  role: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  process: vi.fn(),
  after: vi.fn(),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: h.after,
}));
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.role,
  getCurrentAccount: h.role,
  toErrorResponse: () => new Response('{}', { status: 403 }),
}));
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({ rpc: h.rpc, from: h.from }),
}));
vi.mock('@/lib/ai/learning', () => ({ processLearningQueue: h.process }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  RATE_LIMITS: { adminAction: {} },
  rateLimitResponse: vi.fn(),
}));
import { GET, POST, DELETE } from './route';

describe('Business Brain account controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role.mockResolvedValue({
      accountId: 'own-account',
      userId: 'admin-user',
    });
    h.rpc.mockResolvedValue({ data: 5, error: null });
  });
  it('requires admin access before any mutation or model work', async () => {
    h.role.mockRejectedValue(new Error('Forbidden'));
    expect(
      (
        await POST(
          new Request('http://localhost/api/ai/learning', {
            method: 'POST',
            body: JSON.stringify({ action: 'history' }),
          })
        )
      ).status
    ).toBe(403);
    expect(h.role).toHaveBeenCalledWith('admin');
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
  });
  it.each(['enable', 'pause', 'reset', 'history', 'retry', 'process'])(
    'rejects non-admin %s before accessing the database',
    async (action) => {
      h.role.mockRejectedValue(new Error('Forbidden'));
      const response = await POST(
        new Request('http://localhost/api/ai/learning', {
          method: 'POST',
          body: JSON.stringify({ action }),
        })
      );
      expect(response.status).toBe(403);
      expect(h.rpc).not.toHaveBeenCalled();
      expect(h.after).not.toHaveBeenCalled();
    }
  );
  it.each([
    [null, false],
    [{ enabled: true, opted_in_at: null }, false],
    [{ enabled: false, opted_in_at: '2026-12-04T00:00:00Z' }, false],
    [{ enabled: true, opted_in_at: '2026-12-04T00:00:00Z' }, true],
  ])(
    'reports learning enabled only with explicit consent: %j',
    async (settings, expected) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        range: () => chain,
        maybeSingle: () => chain,
        then: (resolve: (value: unknown) => void) =>
          resolve({ data: settings, error: null }),
      };
      h.role.mockResolvedValue({
        accountId: 'own-account',
        supabase: { from: () => chain },
      });
      const response = await GET(
        new Request('http://localhost/api/ai/learning')
      );
      expect(response.status).toBe(200);
      expect((await response.json()).enabled).toBe(expected);
    }
  );
  it('ignores supplied account IDs and schedules work after the response', async () => {
    const response = await POST(
      new Request('http://localhost/api/ai/learning', {
        method: 'POST',
        body: JSON.stringify({
          action: 'history',
          accountId: 'victim-account',
        }),
      })
    );
    expect(response.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith('manage_ai_chat_learning', {
      p_account_id: 'own-account',
      p_action: 'history',
    });
    expect(h.process).not.toHaveBeenCalled();
    await h.after.mock.calls[0][0]();
    expect(h.process).toHaveBeenCalledWith('own-account', 2);
  });
  it('pause and reset do not launch new generation work', async () => {
    for (const action of ['pause', 'reset']) {
      expect(
        (
          await POST(
            new Request('http://localhost/api/ai/learning', {
              method: 'POST',
              body: JSON.stringify({ action }),
            })
          )
        ).status
      ).toBe(200);
    }
    expect(h.after).not.toHaveBeenCalled();
  });
  it('rejects malformed actions without database changes', async () => {
    expect(
      (
        await POST(
          new Request('http://localhost/api/ai/learning', {
            method: 'POST',
            body: '{}',
          })
        )
      ).status
    ).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it.each(['process', 'enable', 'history'])(
    'reports missing setup for %s without pretending work started',
    async (action) => {
      h.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
      const response = await POST(
        new Request('http://localhost/api/ai/learning', {
          method: 'POST',
          body: JSON.stringify({ action }),
        })
      );
      expect(response.status).toBe(503);
      expect((await response.json()).code).toBe('learning_setup_required');
      expect(h.after).not.toHaveBeenCalled();
    }
  );
  it('does not mislabel an unrelated database outage as missing migration', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: '08006' } });
    const response = await POST(
      new Request('http://localhost/api/ai/learning', {
        method: 'POST',
        body: JSON.stringify({ action: 'process' }),
      })
    );
    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe('learning_unavailable');
    expect(h.after).not.toHaveBeenCalled();
  });
  it('scopes memory deletion to the authenticated account', async () => {
    const eq = vi.fn();
    const chain = {
      delete: vi.fn(() => chain),
      eq,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    eq.mockReturnValue(chain);
    h.from.mockReturnValue(chain);
    const id = '00000000-0000-0000-0000-000000000001';
    expect(
      (
        await DELETE(
          new Request('http://localhost/api/ai/learning', {
            method: 'DELETE',
            body: JSON.stringify({ id, accountId: 'victim-account' }),
          })
        )
      ).status
    ).toBe(200);
    expect(eq).toHaveBeenCalledWith('id', id);
    expect(eq).toHaveBeenCalledWith('account_id', 'own-account');
  });
});

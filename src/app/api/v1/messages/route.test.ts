import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const state = vi.hoisted(() => ({ db: {} as unknown, resolved: vi.fn() }));
vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: async () => ({ accountId: 'acct-1', supabase: state.db }),
}));
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  resolveConversationByPhone: state.resolved,
}));
vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'test-token',
  isLegacyFormat: () => false,
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => state.db }));

const template = {
  id: 't-1',
  user_id: 'u-1',
  name: 'verification_otp',
  language: 'en',
  category: 'Authentication',
  status: 'APPROVED',
  body_text: '{{1}} is your verification code.',
  buttons: [
    {
      type: 'URL',
      text: 'Copy code',
      url: 'https://www.whatsapp.com/otp/code/?code=otp{{1}}',
    },
  ],
};
let sent: {
  template: {
    language: { code: string };
    components: Array<{ parameters: Array<{ text: string }> }>;
  };
};
type QueryResult = { data: unknown; error: null };
interface Query {
  select(): Query;
  eq(key: string, value: unknown): Query;
  limit(): Query;
  insert(): Query;
  update(): Query;
  single(): Promise<QueryResult>;
  maybeSingle(): Promise<QueryResult>;
  then(resolve: (result: QueryResult) => unknown): Promise<unknown>;
}
beforeEach(() => {
  state.resolved
    .mockReset()
    .mockResolvedValue({
      conversationId: 'cv-1',
      contactId: 'ct-1',
      contactCreated: false,
    });
  state.db = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const result = (): QueryResult => ({
        data:
          table === 'conversations'
            ? { contact: { id: 'ct-1', phone: '14155550123' } }
            : table === 'whatsapp_config'
              ? { phone_number_id: 'phone-1', access_token: 'encrypted' }
              : table === 'message_templates'
                ? !filters.language || filters.language === 'en'
                  ? template
                  : null
                : table === 'messages'
                  ? { id: 'm-1' }
                  : null,
        error: null,
      });
      const q: Query = {
        select: () => q,
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return q;
        },
        limit: () => q,
        insert: () => q,
        update: () => q,
        single: async () => result(),
        maybeSingle: async () => result(),
        then: (resolve: (r: QueryResult) => unknown) =>
          Promise.resolve(result()).then(resolve),
      };
      return q;
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, options) => {
      sent = JSON.parse(options.body);
      return Response.json({ messages: [{ id: 'wamid.mock' }] });
    })
  );
});
afterEach(() => vi.unstubAllGlobals());
const request = (t: unknown) =>
  POST(
    new Request('http://localhost/api/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        to: '+14155550123',
        type: 'template',
        template: t,
      }),
    })
  );

it('omitted language uses the stored translation, not en_US', async () => {
  const r = await request({ name: 'verification_otp', params: ['654321'] });
  expect(r.status).toBe(201);
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  expect(sent.template.language).toEqual({ code: 'en' });
  expect(sent.template.components[1].parameters[0].text).toBe('654321');
});

it('accepts Meta language objects and the parameters alias', async () => {
  const r = await request({
    name: 'verification_otp',
    language: { code: 'en' },
    parameters: ['654321'],
  });
  expect(r.status).toBe(201);
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  expect(sent.template.language).toEqual({ code: 'en' });
  expect(sent.template.components[0].parameters[0].text).toBe('654321');
});
it('accepts body components and infers the OTP button', async () => {
  const r = await request({
    name: 'verification_otp',
    components: [
      { type: 'body', parameters: [{ type: 'text', text: '654321' }] },
    ],
  });
  expect(r.status).toBe(201);
});
it.each([
  { language: { unexpected: 'en' } },
  { params: [null] },
  { params: 'invalid' },
  { components: [null] },
  { components: [{ type: 'body', parameters: 'invalid' }] },
  { components: [{ type: 'body', parameters: [null] }] },
  { components: [{ type: 'body', parameters: [{ type: 'text', text: {} }] }] },
])(
  'rejects malformed optional values before resolving contacts: %j',
  async (optional) => {
    const r = await request({ name: 'verification_otp', ...optional });
    expect(r.status).toBe(400);
    expect(state.resolved).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  }
);

it('returns local missing body values as 400, never an upstream 502', async () => {
  const r = await request({ name: 'verification_otp' });
  expect(r.status).toBe(400);
  expect((await r.json()).error.code).toBe('bad_request');
  expect(fetch).not.toHaveBeenCalled();
});
it('preserves safe Meta diagnostics in a JSON upstream error envelope', async () => {
  vi.mocked(fetch).mockResolvedValue(
    Response.json(
      {
        error: {
          message: '(#132001) Template name does not exist in the translation',
          code: 132001,
          type: 'OAuthException',
          error_subcode: 7,
          fbtrace_id: 'trace-1',
          error_data: { details: 'template does not exist in en_US' },
          access_token: 'private',
        },
      },
      { status: 400 }
    )
  );
  const r = await request({
    name: 'verification_otp',
    language: 'en_US',
    params: ['654321'],
  });
  expect(r.status).toBe(502);
  expect(await r.json()).toEqual({
    success: false,
    error: {
      code: 'meta_api_error',
      message: '(#132001) Template name does not exist in the translation',
      details: {
        status: 400,
        code: 132001,
        type: 'OAuthException',
        error_subcode: 7,
        fbtrace_id: 'trace-1',
        details: 'template does not exist in en_US',
      },
    },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('redacts credentials from selected Meta diagnostic text', async () => {
  vi.mocked(fetch).mockResolvedValue(
    Response.json(
      {
        error: {
          message: 'Invalid access_token=secret-example',
          error_data: { details: 'Bearer secret-example' },
          access_token: 'secret-example',
        },
      },
      { status: 401 }
    )
  );
  const r = await request({ name: 'verification_otp', params: ['654321'] });
  expect(r.status).toBe(502);
  const json = JSON.stringify(await r.json());
  expect(json).toContain('[REDACTED]');
  expect(json).not.toContain('secret-example');
});

it.each(['html', 'network', 'timeout', 'malformed_success'])(
  'returns clean JSON for an upstream %s failure',
  async (kind) => {
    if (kind === 'html')
      vi.mocked(fetch).mockResolvedValue(
        new Response('<html>private proxy diagnostics</html>', { status: 502 })
      );
    else if (kind === 'timeout')
      vi.mocked(fetch).mockRejectedValue(
        new DOMException('Timed out', 'TimeoutError')
      );
    else if (kind === 'malformed_success')
      vi.mocked(fetch).mockResolvedValue(
        Response.json({ unexpected: 'private' })
      );
    else
      vi.mocked(fetch).mockRejectedValue(
        new Error('fetch failed: private URL')
      );
    const r = await request({ name: 'verification_otp', params: ['654321'] });
    const b = await r.json();
    expect(r.status).toBe(502);
    expect(b.success).toBe(false);
    expect(b.error.code).toBe('meta_api_error');
    expect(b.error.details).toBeDefined();
    expect(JSON.stringify(b)).not.toContain('private');
  }
);

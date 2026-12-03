import { describe, expect, it } from 'vitest';
import { buildSendComponents } from './template-send-builder';
import type { MessageTemplate } from '@/types';

export const otpTemplate = {
  id: 'template-1',
  account_id: 'acct-1',
  user_id: 'user-1',
  created_at: '2026-01-01T00:00:00Z',
  name: 'verification_otp',
  language: 'en',
  category: 'Authentication',
  status: 'APPROVED',
  body_text: '*{{1}}* is your verification code.',
  header_type: undefined,
  header_content: undefined,
  footer_text: undefined,
  buttons: [
    {
      type: 'URL',
      text: 'Copy code',
      url: 'https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code=otp{{1}}',
    },
  ],
} as MessageTemplate;

describe('synced authentication template', () => {
  it('does not infer an OTP for ordinary marketing URL buttons', () => {
    expect(() =>
      buildSendComponents(
        { ...otpTemplate, category: 'Marketing' },
        { body: ['654321'] }
      )
    ).toThrow(/buttonParams/);
  });
  it('honors explicit button values and never uses a sample as the OTP', () => {
    expect(
      buildSendComponents(otpTemplate, {
        body: ['654321'],
        buttonParams: { 0: '111111' },
      })[1]
    ).toMatchObject({ parameters: [{ type: 'text', text: '111111' }] });
    expect(() => buildSendComponents(otpTemplate)).toThrow(/Body has 1/);
  });
  it('uses the supplied OTP for both body and the stored URL button', () => {
    expect(buildSendComponents(otpTemplate, { body: ['654321'] })).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: '654321' }] },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: '654321' }],
      },
    ]);
  });
});

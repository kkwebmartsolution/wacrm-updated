import { expect, it } from 'vitest';
import { parsePublicTemplate } from './template-input';

it('allows absent optional template fields', () => {
  expect(parsePublicTemplate(null)).toEqual({});
  expect(
    parsePublicTemplate({
      name: 'static',
      language: null,
      params: null,
      components: null,
    })
  ).toMatchObject({ name: 'static' });
});
it('accepts structured body, header and button values', () => {
  const params = {
    body: ['one'],
    headerText: 'header',
    headerMediaId: 'media-1',
    buttonParams: { 0: 'suffix' },
  };
  expect(parsePublicTemplate({ name: 'sample', params }).messageParams).toEqual(
    params
  );
});
it('accepts top-level media and button components', () => {
  expect(
    parsePublicTemplate({ name: 'sample' }, [
      {
        type: 'header',
        parameters: [
          { type: 'image', image: { link: 'https://example.com/image.png' } },
        ],
      },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: 'suffix' }],
      },
      {
        type: 'button',
        sub_type: 'quick_reply',
        index: '1',
        parameters: [{ type: 'payload', payload: 'reply' }],
      },
      {
        type: 'button',
        sub_type: 'copy_code',
        index: '2',
        parameters: [{ type: 'coupon_code', coupon_code: 'SALE' }],
      },
    ]).messageParams
  ).toEqual({
    headerMediaUrl: 'https://example.com/image.png',
    buttonParams: { 0: 'suffix', 1: 'reply', 2: 'SALE' },
  });
});
it.each([
  [],
  'invalid',
  { language: '' },
  { params: {}, parameters: [] },
  { params: [], components: [] },
  { params: { body: 'x' } },
  { params: { buttonParams: [] } },
  { params: { buttonParams: { bad: 'value' } } },
  { params: { headerMediaId: 123 } },
  { components: 'x' },
  { components: [{ type: 'header', parameters: [] }] },
  { components: [{ type: 'body', parameters: [{ type: 'image' }] }] },
  { components: [{ type: 'button', index: -1, parameters: [] }] },
])('rejects unsupported input instead of silently dropping it: %j', (value) => {
  expect(() => parsePublicTemplate(value)).toThrow();
});

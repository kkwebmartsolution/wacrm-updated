import { badRequest } from '@/lib/api/v1/respond';
import type { SendTimeParams } from '@/lib/whatsapp/template-send-builder';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  return value;
}
function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw badRequest(`${field} must be an array`);
  return value.map((item) => text(item, field));
}

/** Normalize supported public API forms without dropping or stringifying bad input. */
export function parsePublicTemplate(value: unknown, topComponents?: unknown) {
  if (value == null) return {};
  if (!record(value)) throw badRequest('template must be an object');
  const name =
    value.name == null ? undefined : text(value.name, 'template.name').trim();
  const rawLanguage = record(value.language)
    ? value.language.code
    : value.language;
  const language =
    value.language == null
      ? undefined
      : text(rawLanguage, 'template.language').trim();
  if (language === '') throw badRequest('template.language must not be empty');
  if (value.params != null && value.parameters != null)
    throw badRequest('Use params or parameters, not both');
  const rawParams = value.params ?? value.parameters;
  const components = value.components ?? topComponents;
  let params: string[] | undefined;
  let messageParams: SendTimeParams | undefined;
  if (rawParams != null) {
    if (Array.isArray(rawParams))
      params = strings(rawParams, 'template.params');
    else if (record(rawParams)) {
      messageParams = {};
      if (rawParams.body != null)
        messageParams.body = strings(rawParams.body, 'params.body');
      for (const key of [
        'headerText',
        'headerMediaUrl',
        'headerMediaId',
      ] as const) {
        if (rawParams[key] != null)
          messageParams[key] = text(rawParams[key], `params.${key}`);
      }
      if (rawParams.buttonParams != null) {
        if (!record(rawParams.buttonParams))
          throw badRequest('params.buttonParams must be an object');
        messageParams.buttonParams = {};
        for (const [index, val] of Object.entries(rawParams.buttonParams)) {
          if (!/^\d+$/.test(index))
            throw badRequest('Button index must be a non-negative integer');
          messageParams.buttonParams[Number(index)] = text(
            val,
            'button parameter'
          );
        }
      }
    } else throw badRequest('template.params must be an array or object');
  }
  if (components != null) {
    if (!Array.isArray(components))
      throw badRequest('template.components must be an array');
    if (rawParams != null)
      throw badRequest('Use params or components, not both');
    messageParams = {};
    const seen = new Set<string>();
    for (const component of components) {
      if (!record(component))
        throw badRequest('Each component must be an object');
      const type = text(component.type, 'component.type').toLowerCase();
      if (!Array.isArray(component.parameters))
        throw badRequest('component.parameters must be an array');
      const index = component.index ?? '0';
      const key = type === 'button' ? `${type}:${index}` : type;
      if (seen.has(key)) throw badRequest('Duplicate template component');
      seen.add(key);
      const values = component.parameters.map((p: unknown) => {
        if (!record(p)) throw badRequest('Each parameter must be an object');
        return p;
      });
      const parameterText = (p: Record<string, unknown>) => {
        if (p.type !== 'text')
          throw badRequest('This component requires text parameters');
        return text(p.text, 'parameter.text');
      };
      if (type === 'body') messageParams.body = values.map(parameterText);
      else if (type === 'header') {
        if (values.length !== 1)
          throw badRequest('Header requires one parameter');
        const p = values[0];
        if (p.type === 'text') messageParams.headerText = parameterText(p);
        else if (
          p.type === 'image' ||
          p.type === 'video' ||
          p.type === 'document'
        ) {
          const media = p[p.type];
          if (!record(media) || (!media.link && !media.id))
            throw badRequest('Header media requires a link or id');
          if (media.link != null)
            messageParams.headerMediaUrl = text(
              media.link,
              'header media link'
            );
          if (media.id != null)
            messageParams.headerMediaId = text(media.id, 'header media id');
        } else throw badRequest('Unsupported header parameter');
      } else if (type === 'button') {
        if (!/^(0|[1-9]\d*)$/.test(String(index)))
          throw badRequest('Invalid button index');
        if (values.length !== 1)
          throw badRequest('Button requires one parameter');
        const p = values[0];
        const subtype = component.sub_type;
        const buttonValue =
          subtype === 'url'
            ? parameterText(p)
            : subtype === 'quick_reply' && p.type === 'payload'
              ? text(p.payload, 'parameter.payload')
              : subtype === 'copy_code' && p.type === 'coupon_code'
                ? text(p.coupon_code, 'parameter.coupon_code')
                : undefined;
        if (buttonValue === undefined)
          throw badRequest('Unsupported button parameter');
        (messageParams.buttonParams ??= {})[Number(index)] = buttonValue;
      } else throw badRequest('Unsupported template component');
    }
  }
  return { name, language, params, messageParams };
}

# Public API template sends

`POST /api/v1/messages` uses the account selected by the API key; no sender ID or Meta token belongs in the request body.

```json
{
  "to": "<authorized E.164 test recipient>",
  "type": "template",
  "template": {
    "name": "verification_otp",
    "language": "en",
    "params": ["<actual one-time code>"]
  }
}
```

- Omit `language` to use the locally stored translation (the existing `en_US` preference remains when available). An explicit language is never silently replaced by another translation. `{ "code": "en" }` is also accepted.
- `params` accepts positional body strings or `{ "body": ["..."], "headerText": "...", "headerMediaUrl": "...", "headerMediaId": "...", "buttonParams": { "0": "..." } }`. `parameters` is an alias for `params`.
- Alternatively, use Meta-style `components` in `template` or at the top level. Supported parameters: body text, header text/media, URL button text, quick-reply payload, and copy-code coupon code. Do not mix `params` and `components`.
- The stored template defines header/button types. A synced Authentication template's WhatsApp OTP URL button receives the same code as body `{{1}}` unless explicitly overridden. Marketing copy-code coupons remain separate; sample codes are never used as an authentication OTP.
- Invalid optional shapes fail with HTTP 400 before contact resolution. Missing template values also fail with 400 rather than pretending Meta rejected a request.
- Upstream failures return HTTP 502 and JSON:

```json
{
  "success": false,
  "error": {
    "code": "meta_api_error",
    "message": "(#132001) Template name does not exist in the translation",
    "details": { "status": 400, "code": 132001 }
  }
}
```

`details` includes only selected upstream diagnostics (HTTP status, Meta code/subcode, type, trace ID and detail text). HTML bodies, arbitrary response fields and raw network exceptions are not returned. Do not automatically retry uncertain network failures: Meta may already have accepted the message.

## Regression verification

Run `npm test` and `npm run typecheck`. The public route tests exercise the real input parser, shared send core, template builder and Meta HTTP helper with mocked authentication, database and fetch. No real messages are sent by these tests.

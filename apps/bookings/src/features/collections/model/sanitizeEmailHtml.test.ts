import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeEmailHref, sanitizeEmailStyle } from './sanitizeEmailHtml.ts';

test('sanitizeEmailHref allows only http, https, and mailto URLs without control characters', () => {
  assert.equal(sanitizeEmailHref('https://status.example.com/ABC12'), 'https://status.example.com/ABC12');
  assert.equal(sanitizeEmailHref('http://status.example.com/ABC12'), 'http://status.example.com/ABC12');
  assert.equal(sanitizeEmailHref('mailto:student@example.com'), 'mailto:student@example.com');

  assert.equal(sanitizeEmailHref('javascript:alert(1)'), null);
  assert.equal(sanitizeEmailHref('\u0001javascript:alert(1)'), null);
  assert.equal(sanitizeEmailHref('java\tscript:alert(1)'), null);
  assert.equal(sanitizeEmailHref('data:image/svg+xml,<svg onload=alert(1)>'), null);
  assert.equal(sanitizeEmailHref('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeEmailHref('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeEmailHref('//evil.example.com/phish'), null);
});

test('sanitizeEmailStyle allows safe email formatting and rejects CSS injection', () => {
  assert.equal(
    sanitizeEmailStyle('color: #172033; font-size: 14px; margin: 0 0 0.25rem; line-height: 1.25;'),
    'color: #172033; font-size: 14px; margin: 0 0 0.25rem; line-height: 1.25',
  );
  assert.equal(sanitizeEmailStyle('background-image: url(https://evil.example/leak)'), null);
  assert.equal(sanitizeEmailStyle('color: red; background-color: url(javascript:alert(1))'), 'color: red');
  assert.equal(sanitizeEmailStyle('position: fixed; inset: 0; z-index: 99999'), null);
  assert.equal(sanitizeEmailStyle('color: expression(alert(1))'), null);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MobileNav } from '../../src/features/availability/components/MobileNav';

test('mobile time slot buttons have distinct names even at the first slot', () => {
  const html = renderToStaticMarkup(
    createElement(MobileNav, {
      currentSlot: undefined,
      onPrev: () => {},
      onNext: () => {},
      isPrevDisabled: true,
      isNextDisabled: false,
    }),
  );
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  assert.match(buttons[0], /aria-label="Previous time slot"/);
  assert.match(buttons[1], /aria-label="Next time slot"/);
});

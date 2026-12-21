import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  bindNative,
  Button,
  Heading,
  Card,
  Stack,
  SearchField,
  Field,
  Navigation,
  Disclosure,
  Status,
} from '../react/index.js';

test('React button preserves CLJC variant, busy and destructive precedence', () => {
  const html = renderToStaticMarkup(
    React.createElement(Button, { busy: true, disabled: false, destructive: true, attrs: { disabled: false } }, 'Working'),
  );
  assert.match(html, /<button[^>]*class="awai-button awai-button--primary"/);
  assert.match(html, /type="button"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /data-destructive="true"/);
  assert.throws(() => Button({ variant: 'invented' }), /unknown button variant/);
});

test('React wrappers render text safely and keep semantic structure', () => {
  const html = renderToStaticMarkup(
    React.createElement(Stack, null,
      React.createElement(Heading, { level: 2 }, '<img src=x onerror=alert(1)>'),
      React.createElement(Card, null, 'Card text'),
      React.createElement(Disclosure, { label: 'Details' }, 'Supplemental'),
      React.createElement(Status, null, 'Saved'),
    ),
  );
  assert.match(html, /<h2 class="awai-heading">&lt;img src=x onerror=alert\(1\)&gt;<\/h2>/);
  assert.match(html, /class="awai-card"/);
  assert.match(html, /<details class="awai-disclosure"><summary>Details<\/summary>Supplemental<\/details>/);
  assert.match(html, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.doesNotMatch(html, /<img/);
});

test('React search field keeps a real label, error association and local-icon guard', () => {
  const html = renderToStaticMarkup(
    React.createElement(SearchField, { id: 'q', label: 'Find', error: 'Try again', value: '' }),
  );
  assert.match(html, /<label for="q" class="awai-sr-only">Find<\/label>/);
  assert.match(html, /aria-describedby="q-error"/);
  assert.match(html, /<p id="q-error" class="awai-error">Try again<\/p>/);
  assert.throws(() => renderToStaticMarkup(React.createElement(SearchField, { id: 'q', label: 'Find', iconSrc: 'https://example.com/x.svg' })), /bundled local path/);
  assert.throws(() => renderToStaticMarkup(React.createElement(SearchField, { id: 'q' })), /search label/);
});

test('React field forwards hint and error IDs and accepts a render function', () => {
  const html = renderToStaticMarkup(
    React.createElement(Field, {
      id: 'name',
      label: 'Name',
      hint: 'Public only',
      error: 'Required',
      control: ({ id, ...aria }) => React.createElement('input', { id, ...aria }),
    }),
  );
  assert.match(html, /aria-describedby="name-hint name-error"/);
  assert.match(html, /aria-invalid="true"/);
  assert.equal((html.match(/<label/g) ?? []).length, 1);
});

test('React navigation accepts local fragments only and marks one current page', () => {
  const html = renderToStaticMarkup(
    React.createElement(Navigation, {
      label: 'Main',
      current: 'a',
      items: [{ id: 'a', label: 'A', href: '#a' }, { id: 'b', label: 'B', href: '#b' }],
    }),
  );
  assert.match(html, /aria-label="Main"/);
  assert.match(html, /href="#a" aria-current="page"/);
  assert.doesNotMatch(html, /href="#b" aria-current/);
  assert.throws(() => renderToStaticMarkup(React.createElement(Navigation, { label: 'Main', items: [{ label: 'X', href: 'javascript:alert(1)' }] })), /local fragment/);
});

test('bindNative decorates existing controls without replacing them', () => {
  const classes = new Set();
  const rootClasses = new Set();
  const native = {
    classList: { add: (...names) => names.forEach((name) => classes.add(name)), toggle: (name, active) => active ? classes.add(name) : classes.delete(name) },
    matches: (selector) => selector === '.secondary',
    closest: () => null,
  };
  const root = {
    classList: { add: (...names) => names.forEach((name) => rootClasses.add(name)) },
    querySelectorAll: () => [native],
  };
  const OriginalObserver = globalThis.MutationObserver;
  let disconnected = false;
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() { disconnected = true; }
  };
  try {
    const dispose = bindNative(root, { tonal: '.secondary' });
    assert.ok(rootClasses.has('awai-ui'));
    assert.ok(rootClasses.has('awai-native-host'));
    assert.ok(classes.has('awai-button'));
    assert.ok(classes.has('awai-button--tonal'));
    assert.ok(!classes.has('awai-button--primary'));
    dispose();
    assert.equal(disconnected, true);
  } finally {
    globalThis.MutationObserver = OriginalObserver;
  }
});

// Small DOM helpers. Data reaches the page only as text nodes.

export function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}

export const button = (text, onclick, attributes = {}) =>
  el('button', { type: 'button', onclick, ...attributes }, text);

// A row of plain captions, one of them picked. `options` is [[value, caption], ...].
export function choice(label, options, onPick) {
  const buttons = new Map(options.map(([value, caption]) => [value, button(caption, () => onPick(value))]));
  const element = el('div', { class: 'choice', role: 'group', 'aria-label': label }, ...buttons.values());
  const set = (picked) => {
    for (const [value, item] of buttons) item.setAttribute('aria-pressed', String(value === picked));
  };
  return { element, set };
}

// Makes characters that would hide, break or reorder a name visible: control characters and line
// breaks, spaces at the end, invisible and direction-changing characters, lone surrogates.
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]| (?= *$)/gu;

const SYMBOLS = { '\n': '↵', '\t': '⇥', ' ': '␣' };

export function visible(text) {
  return text.replace(HIDDEN, (character) => SYMBOLS[character] ??
    `<U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);
}

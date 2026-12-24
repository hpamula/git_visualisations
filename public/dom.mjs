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

// Puts a slash between things to choose from.
export const slashed = (items) => items.flatMap((item, index) =>
  index ? [el('span', { class: 'slash', 'aria-hidden': 'true' }, '/'), item] : [item]);

// A row of plain captions, one of them picked. `options` is [[value, caption], ...]. A click on the picked one does
// nothing.
export function choice(label, options, onPick) {
  let current;
  const buttons = new Map(options.map(([value, caption]) => (
    [value, button(caption, () => { if (value !== current) onPick(value); })])));
  const element = el('div', { class: 'choice', role: 'group', 'aria-label': label }, ...slashed([...buttons.values()]));
  const set = (picked) => {
    current = picked;
    for (const [value, item] of buttons) item.setAttribute('aria-pressed', String(value === picked));
  };
  return { element, set };
}

// With Ctrl, or Command, a click or a key takes away what it adds otherwise.
export const isRemoving = (event) => event.ctrlKey || event.metaKey;

// Rows are thin, so the button of the mouse may go up on the next one, and then the click belongs to neither
// of them. It means the row where the button went down, unless the pointer went further away.
export function followPresses(element) {
  let pressed = null; // the last pointerdown
  element.addEventListener('pointerdown', (event) => { pressed = event; });
  const isDragged = (event) => Boolean(pressed)
    && Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > 3;
  return { isDragged, targetOf: (event) => (pressed && !isDragged(event) ? pressed.target : event.target) };
}

// Makes characters that would hide, break or reorder a name visible: control characters and line
// breaks, invisible and direction-changing characters, lone surrogates, spaces at the end.
// Joiners and variation selectors stay where they belong: after characters from outside ASCII.
const HIDDEN = new RegExp([
  '[\\p{Cc}\\p{Zl}\\p{Zp}\\p{Cs}]',
  '(?<=^|[ -~])[\\u200c\\u200d\\ufe00-\\ufe0f](?!\\u20e3)',
  '(?![\\u200c\\u200d\\ufe00-\\ufe0f])\\p{Default_Ignorable_Code_Point}',
].join('|'), 'gu');
const SYMBOLS = { '\n': '↵', '\t': '⇥' };

const codeOf = (character) => `<U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`;

export function visible(text) {
  const end = text.trimEnd().length;
  return (text.slice(0, end) + text.slice(end).replace(/\p{Zs}/gu, '␣')).replace(HIDDEN, (character) =>
    SYMBOLS[character] ?? codeOf(character));
}

// In a path also every space that only looks like the usual one.
export const visiblePath = (path) => visible(path).replace(/(?! )\p{Zs}/gu, codeOf);

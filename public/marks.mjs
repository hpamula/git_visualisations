// What marks rows of both lists: two squares before each row, and a strip over the scrollbar.
import { el } from './dom.mjs';

const SQUARE = { most: 7, least: 4, dot: 3 }; // px
const MARK = 2; // px, its height

// The first square is lit when the row is picked and otherwise only a dot, the second one when it is pointed
// at or has to do with what is pointed at in the other list. They stand in the middle of `height` px, which begin
// `top` px below the start of the row. Everything is in whole pixels, so that they are sharp.
export function placeSquares(list, height, top = 0) {
  const place = (name, width, most) => {
    const own = Math.min(most, height);
    list.style.setProperty(`--${name}-left`, `${Math.floor((square - width) / 2)}px`);
    list.style.setProperty(`--${name}-top`, `${top + Math.floor((height - own) / 2)}px`);
    list.style.setProperty(`--${name}-width`, `${width}px`);
    list.style.setProperty(`--${name}-height`, `${own}px`);
  };
  const square = Math.min(SQUARE.most, Math.max(SQUARE.least, height));
  place('lit', square, SQUARE.most);
  place('dot', SQUARE.dot, SQUARE.dot);
}

// Tells which rows have a sign: `set(row, hasSign)` is called only for those that change, for there are thousands of
// rows, and signs change with every move of the pointer.
export function createSign(set) {
  let signed = new Set();
  return (rows) => {
    const next = new Set(rows);
    for (const row of signed.difference(next)) set(row, false);
    for (const row of next.difference(signed)) set(row, true);
    signed = next;
  };
}

// The strip has a mark for every row that stands out, also far out of sight: in its left half for what has
// to do with picked rows of the other list, in the right half with the one that is pointed at.
export function withMarks(list) {
  const strip = el('div', { class: 'marks' });
  const places = { picked: [], pointed: [] }; // fractions of the length of the list

  // Marks that touch each other are one element: they are drawn again with every move of the pointer, and there may be
  // one for every px.
  function marksOf(kind, room) {
    const spans = [];
    for (const place of places[kind]) {
      const top = Math.round(place * room);
      if (top > (spans.at(-1)?.bottom ?? -1)) spans.push({ top, bottom: top });
      spans.at(-1).bottom = top + MARK;
    }
    return spans.map(({ top, bottom }) => {
      const mark = el('span', { class: `of-${kind}` });
      mark.style.setProperty('top', `${top}px`);
      mark.style.setProperty('height', `${bottom - top}px`);
      return mark;
    });
  }

  // To be called also when rows get another height; the height of the list itself is watched here.
  function draw() {
    const isLonger = list.scrollHeight > list.clientHeight;
    const room = strip.clientHeight - MARK;
    strip.replaceChildren(...(isLonger ? ['picked', 'pointed'].flatMap((kind) => marksOf(kind, room)) : []));
  }
  new ResizeObserver(draw).observe(list);

  return {
    element: el('div', { class: 'marked' }, list, strip),
    draw,
    // `kind` is 'picked' or 'pointed'.
    show(kind, all) {
      places[kind] = all;
      draw();
    },
  };
}

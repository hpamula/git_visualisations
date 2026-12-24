// What marks rows of both lists: two squares before each row, and a strip over the scrollbar.
import { el } from './dom.mjs';

const SQUARE = { most: 7, least: 4, dot: 3 }; // px

// The first square is lit when the row is picked and otherwise only a dot, the second one when it is pointed
// at. They stand in the middle of `height` px, which begin `top` px below the start of the row. Everything
// is in whole pixels, so that they are sharp.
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

// The strip has a mark for every row that stands out, also far out of sight.
export function withMarks(list) {
  const strip = el('div', { class: 'marks' });
  let places = []; // fractions of the length of the list

  // To be called also when rows get another height; the height of the list itself is watched here.
  function draw() {
    const isLonger = list.scrollHeight > list.clientHeight;
    const lines = new Set(isLonger ? places.map((place) => Math.round(place * (strip.clientHeight - 2))) : []);
    strip.replaceChildren(...[...lines].map((top) => {
      const mark = el('span');
      mark.style.setProperty('top', `${top}px`);
      return mark;
    }));
  }
  new ResizeObserver(draw).observe(list);

  return {
    element: el('div', { class: 'marked' }, list, strip),
    draw,
    show(next) {
      places = next;
      draw();
    },
  };
}

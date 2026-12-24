// A strip over the scrollbar of a list, with a mark for every row that stands out, also far out of sight.
import { el } from './dom.mjs';

export function withMarks(list) {
  const strip = el('div', { class: 'marks' });
  return {
    element: el('div', { class: 'marked' }, list, strip),

    // `places` are fractions of the length of the list.
    show(places) {
      const isLonger = list.scrollHeight > list.clientHeight;
      const lines = new Set(isLonger ? places.map((place) => Math.round(place * (strip.clientHeight - 2))) : []);
      strip.replaceChildren(...[...lines].map((top) => {
        const mark = el('span');
        mark.style.setProperty('top', `${top}px`);
        return mark;
      }));
    },
  };
}

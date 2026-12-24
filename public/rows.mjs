// One row per file, in two views: bars with an indent, or frames around the file's name.
import { el, visiblePath } from './dom.mjs';
import { sizeOf } from './scale.mjs';
import { sizeText, strings } from './strings.mjs';

export const ROW = { bars: 6, names: 24 }; // px from one row to the next; that of bars can be changed
const MARGIN = 6; // px from the edge of a frame to the name
const INDENT = 16; // px per directory level
export const GUTTER = 24; // px before all files, for the two squares; as in style.css
export const GROUP = 100; // rows

export const indentOf = (file) => GUTTER + (file.path.split('/').length - 1) * INDENT;

const isAscii = (text) => /^[ -~]*$/.test(text);

// Names written from right to left must not change places with each other, so each one stands apart.
const directories = (path) => (isAscii(path) ? [path]
  : path.split('/').slice(0, -1).flatMap((name) => [el('span', { class: 'segment' }, name), '/']));

// The sign of a comparison, the directory and the name.
export function nameOf(file) {
  const path = visiblePath(file.path);
  const slash = path.lastIndexOf('/') + 1;
  return [
    ...(file.status ? [el('span', { class: `sign ${file.status}` }, strings.signs[file.status])] : []),
    ...(slash ? [el('span', { class: 'directory' }, ...directories(path.slice(0, slash)))] : []),
    el('span', { class: 'base' }, path.slice(slash)),
  ];
}

// All that is known about a file besides its name.
export const factsOf = (file, rateText) => [
  sizeText(file), ...(file.twin ? [strings.twin(visiblePath(file.twin))] : []), ...(rateText ? [rateText(file)] : []),
].join('  ');

// The same as one text, as wide as the line in the header.
export const nameText = (file, rateText) => `${file.status ? '  ' : ''}${visiblePath(file.path)}  ${factsOf(file, rateText)}`;

// The same as a line to copy.
export const lineOf = (file) => {
  const sign = strings.signs[file.status];
  return `${sign ? `${sign} ` : ''}${visiblePath(file.path)}  ${file.missing ? strings.notInVersion : factsOf(file)}`;
};

const label = (file, rateText) => `${strings.signs[file.status] ?? ''} ${visiblePath(file.path)}, ${factsOf(file, rateText)}`.trim();

function barElement({ at, span, color, size, rate }, value) {
  const isRate = rate !== undefined;
  const element = el('span', { class: `part ${color}` });
  if (at) element.style.setProperty('--at', at);
  if (span !== 1) element.style.setProperty('--span', span);
  element.style.setProperty('width', isRate ? `calc(var(--rate) * ${rate})` : `calc(var(--unit) * ${value(size)})`);
  return element;
}

const rowOf = (file, rateText, ...children) =>
  el('li', { class: 'file', role: 'option', 'aria-selected': 'false', 'aria-label': label(file, rateText) }, ...children);

function barRow(file, rateText) {
  const row = rowOf(file, rateText);
  row.style.setProperty('--start', `${indentOf(file)}px`);
  return row;
}

// Texts lie over the bars, one in each slot: the name, then what `linesOf` tells.
function nameRow(file, rateText, lines) {
  const place = (element, at) => {
    element.style.setProperty('left', `${MARGIN + indentOf(file)}px`);
    if (at) element.style.setProperty('--at', at);
    return element;
  };
  const name = place(el('div', { class: 'name' }, ...nameOf(file)), 0);
  if (!file.copies && sizeOf(file) === null) name.append(el('span', { class: 'unknown' }, strings.noContent));
  const others = lines.flatMap((text, index) => (text ? [place(el('div', { class: 'name fact' }, text), index + 1)] : []));
  return rowOf(file, rateText, name, ...others);
}

// Measures texts in a font of a fixed width; only characters from outside ASCII may differ in it. They are measured
// together, and only once: the same few come in every text about sizes and changes.
export function createRuler(font) {
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = font;
  const column = pen.measureText('0').width;
  const widths = new Map(); // characters -> px
  const width = (text) => {
    const others = text.replace(/[ -~]+/g, '');
    if (!widths.has(others)) widths.set(others, pen.measureText(others).width);
    return (text.length - others.length) * column + widths.get(others);
  };
  return {
    column,
    width,
    // How many characters of ASCII take at least as many lines. A wide character that does not fit at the
    // end of a line leaves a gap there, hence the extra tenth.
    columns: (text) => (isAscii(text) ? text.length : Math.ceil((width(text) / column) * 1.1) + 1),
  };
}

// The room taken by the longest text in its row, in px.
function longestName(files, lines, ruler) {
  let longest = 0;
  for (const [index, file] of files.entries()) {
    const extra = (file.status ? 2 : 0) + (!file.copies && sizeOf(file) === null ? 2 + strings.noContent.length : 0);
    const name = ruler.width(visiblePath(file.path)) + extra * ruler.column;
    const width = Math.max(name, ...lines[index].map((text) => ruler.width(text)));
    longest = Math.max(longest, Math.ceil(MARGIN + indentOf(file) + width));
  }
  return longest;
}

// Rows come in groups, and the browser skips the work for groups out of sight (content-visibility),
// so that thousands of files appear at once and names still can be searched with the browser's own search.
// A skipped group has no known width, hence --longest.
// `bars` are those of each file, see barsOf(); `linesOf` gives the texts below the name of a file, `rateText` tells how
// often it changes, if rows have to do with that.
export function createRows(view, files, { bars, value, ruler, linesOf, rateText }) {
  const lines = view === 'names' ? files.map(linesOf) : [];
  const rows = files.map((file, index) => {
    const row = view === 'bars' ? barRow(file, rateText) : nameRow(file, rateText, lines[index]);
    row.prepend(...bars[index].filter(({ size }) => size !== null).map((bar) => barElement(bar, value)));
    return row;
  });
  const longest = view === 'names' ? longestName(files, lines, ruler) : 0;
  const groups = [];
  for (let start = 0; start < rows.length; start += GROUP) {
    const members = rows.slice(start, start + GROUP);
    const group = el('ul', { role: 'group' }, ...members);
    group.style.setProperty('height', `calc(var(--step) * ${members.length})`);
    group.style.setProperty('--longest', `${longest}px`);
    groups.push(group);
  }
  return { rows, groups };
}

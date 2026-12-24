// The list of keyboard shortcuts, opened in the panel with a button.
import { button, el } from './dom.mjs';
import { strings } from './strings.mjs';

export function createShortcuts() {
  // With the focus, keys scroll it when it does not fit.
  const body = el('div', {
    class: 'shortcuts', id: 'shortcuts', hidden: '', tabindex: '0', role: 'region', 'aria-label': strings.shortcuts,
  }, ...strings.shortcutGroups.flatMap(({ name, keys }) => [
    el('h2', {}, name),
    el('dl', {}, ...keys.flatMap(([key, action]) => [el('dt', {}, key), el('dd', {}, action)])),
  ]));

  const toggle = button(strings.shortcuts, () => {
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
  }, { 'aria-expanded': 'false', 'aria-controls': 'shortcuts' });

  return { toggle, body };
}

// The colour settings: a swatch and a hex field per colour and theme, three sliders under a clicked swatch.
/* global theme */
import { button, el, visible } from './dom.mjs';
import { EXTENSION_COLORS } from './extensions.mjs';
import { strings } from './strings.mjs';

export function hexToHsl(hex) {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const range = max - min;
  const lightness = (max + min) / 2;
  if (range === 0) return [0, 0, lightness * 100];
  const saturation = range / (1 - Math.abs(2 * lightness - 1));
  const sector = max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return [sector * 60, saturation * 100, lightness * 100];
}

export function hslToHex([hue, saturation, lightness]) {
  const l = lightness / 100;
  const amplitude = (saturation / 100) * Math.min(l, 1 - l);
  const channel = (n) => {
    const k = (n + hue / 30) % 12;
    const value = l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export function parseHex(text) {
  const match = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  return match && `#${match[1].toLowerCase()}`;
}

function createSliders(name, role, label, onInput) {
  const hsl = hexToHsl(theme.color(name, role));
  const inputs = strings.sliders.map((caption, index) => {
    const input = el('input', {
      type: 'range', min: '0', max: index === 0 ? '360' : '100', step: '1',
      'aria-label': `${caption}: ${label}`,
      oninput() {
        hsl[index] = Number(input.value);
        onInput(hslToHex(hsl));
      },
    });
    return input;
  });
  const show = () => inputs.forEach((input, index) => { input.value = String(Math.round(hsl[index])); });
  show();
  return {
    element: el('div', { class: 'sliders' },
      ...inputs.map((input, index) => el('label', {}, el('span', {}, strings.sliders[index]), input))),
    set(hex) {
      hsl.splice(0, 3, ...hexToHsl(hex));
      show();
    },
  };
}

export function createColors() {
  const fields = new Map(); // variable -> { name, role, input }
  let open = null; // { swatch, key, sliders }
  let extensions = [];

  function close() {
    open?.swatch.setAttribute('aria-expanded', 'false');
    open?.sliders.element.remove();
    open = null;
  }

  function nameOf(role) {
    const extension = extensions[EXTENSION_COLORS.indexOf(role)];
    return extension === undefined ? strings.colorNames[role] : visible(strings.extension(extension));
  }

  function markValid(input, valid) {
    input.setAttribute('aria-invalid', String(!valid));
    showReset();
  }

  function cells(role, row) {
    return theme.names.toReversed().flatMap((name) => {
      const key = theme.variable(name, role);
      const label = strings.colorOf(nameOf(role), strings.themes[name]);

      const input = el('input', {
        type: 'text', class: 'mono', spellcheck: 'false', autocomplete: 'off', 'aria-label': label,
        oninput() {
          const hex = parseHex(input.value);
          markValid(input, hex);
          if (!hex) return;
          theme.setColor(name, role, hex);
          if (open?.key === key) open.sliders.set(hex);
        },
      });
      fields.set(key, { name, role, input });

      const swatch = button('', () => {
        const same = open?.key === key;
        close();
        if (same) return;
        const sliders = createSliders(name, role, label, (hex) => {
          input.value = hex;
          markValid(input, true);
          theme.setColor(name, role, hex);
        });
        open = { swatch, key, sliders };
        swatch.setAttribute('aria-expanded', 'true');
        row.after(sliders.element);
      }, { class: 'swatch', 'aria-expanded': 'false', 'aria-label': label });
      swatch.style.setProperty('background-color', `var(${key})`);

      return [swatch, input];
    });
  }

  function showValues() {
    for (const { name, role, input } of fields.values()) {
      input.value = theme.color(name, role);
      markValid(input, true);
    }
  }

  const reset = button(strings.resetColors, () => {
    if (isUntouched()) return;
    close();
    theme.reset();
    showValues();
  });
  const isUntouched = () => !theme.isCustom()
    && ![...fields.values()].some(({ input }) => input.getAttribute('aria-invalid') === 'true');
  function showReset() {
    reset.setAttribute('aria-disabled', String(isUntouched()));
  }
  theme.onChange(showReset);

  const rows = el('div');
  function setExtensions(list) {
    if (list.join() !== extensions.join()) showExtensions(list);
  }

  function showExtensions(list) {
    close();
    extensions = list;
    rows.replaceChildren(...theme.roles.map((role) => {
      const row = el('div', { class: 'color' }, el('span', {}, nameOf(role)));
      row.append(...cells(role, row));
      return row;
    }));
    showValues();
  }
  showExtensions([]);

  const body = el('div', { class: 'colors', id: 'colors', hidden: '' },
    el('div', { class: 'color heading' }, el('span'),
      ...theme.names.toReversed().map((name) => el('span', {}, strings.themes[name]))),
    rows, reset);

  const toggle = button(strings.colors, () => {
    close();
    showValues();
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
  }, { 'aria-expanded': 'false', 'aria-controls': 'colors' });

  return { toggle, body, setExtensions };
}

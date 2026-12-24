// Theme and palette. A classic script in <head>, so the right background is there on the first paint.
// The default colours live in style.css as --dark-* and --light-*; user colours override them inline.
globalThis.theme = (() => {
  const roles = ['bg', 'fg', 'muted', 'accent', 'current', 'ext1', 'ext2', 'ext3', 'ext4', 'ext5', 'added', 'removed'];
  const names = ['light', 'dark'];
  const storageKey = 'git-visualisations';
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const isHex = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);
  const variable = (name, role) => `--${name}-${role}`;

  const defaults = {};
  const styles = getComputedStyle(root);
  for (const name of names) {
    for (const role of roles) {
      defaults[variable(name, role)] = styles.getPropertyValue(variable(name, role)).trim();
    }
  }

  let chosen = null; // null: follow the system
  let custom = {};

  const listeners = [];
  const current = () => chosen ?? (system.matches ? 'dark' : 'light');

  function apply() {
    root.dataset.theme = current();
    for (const key of Object.keys(defaults)) {
      if (custom[key]) root.style.setProperty(key, custom[key]);
      else root.style.removeProperty(key);
    }
    for (const listener of listeners) listener();
  }

  function load() {
    chosen = null;
    custom = {};
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey)) ?? {};
      if (names.includes(saved.theme)) chosen = saved.theme;
      for (const key of Object.keys(defaults)) {
        if (isHex(saved.colors?.[key])) custom[key] = saved.colors[key];
      }
    } catch { /* no storage or damaged data: defaults */ }
    apply();
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ theme: chosen, colors: custom }));
    } catch { /* works without storage, only not remembered */ }
    apply();
  }

  system.addEventListener('change', apply);
  // Another tab saved its choice: take it over, or saving here would undo it.
  addEventListener('storage', (event) => { if (event.key === storageKey) load(); });
  load();

  return {
    roles,
    names,
    variable,
    current,
    onChange: (listener) => listeners.push(listener),
    choose(name) { chosen = name; save(); },
    color: (name, role) => custom[variable(name, role)] ?? defaults[variable(name, role)],
    setColor(name, role, hex) {
      if (!isHex(hex)) return;
      const key = variable(name, role);
      if (hex === defaults[key]) delete custom[key];
      else custom[key] = hex;
      save();
    },
    isCustom: () => Object.keys(custom).length > 0,
    reset() { custom = {}; save(); },
  };
})();

// Every text shown to the user, in Polish, and the formatting of numbers, sizes and dates.

const plural = (n, one, few, many) => {
  if (n === 1) return one;
  const tens = n % 100;
  const units = n % 10;
  return units >= 2 && units <= 4 && !(tens >= 12 && tens <= 14) ? few : many;
};

const count = (n, ...forms) => `${n} ${plural(n, ...forms)}`;

const pad = (n) => String(n).padStart(2, '0');

export function formatDate(date) {
  if (Number.isNaN(date.getTime())) return strings.unknownDate;
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = (bytes / 1024).toFixed(1);
  return Number(kilobytes) < 1024 ? `${kilobytes} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

// The size of a file; in a comparison, those of its copies in group 1 and in group 2.
export function sizeText({ size, status, copies }) {
  const text = (bytes) => (bytes === null ? strings.noContent : formatSize(bytes));
  if (!copies) return text(size);
  if (status === 'same') return `${text(copies[0].size)}, ${strings.identical}`;
  return byGroup(copies, (copy) => `${text(copy.size)}${copy.name ? ` ${copy.name}` : ''}`);
}

// Texts about copies of one file: ' + ' within a group, an arrow from group 1 to group 2.
export const byGroup = (copies, text) => [1, 2]
  .map((group) => copies.filter((copy) => copy.group === group).map(text).join(' + '))
  .filter(Boolean).join(' → ');

export const strings = {
  loading: 'wczytuję…',
  comparing: (done, all) => `porównuję… ${done} z ${all}`,

  repos: 'repozytoria',
  groups: 'porównaj grupy',
  groupsTitle: 'porównanie grup repo',
  inGroup: (repo, group) => `${repo}, grupa ${group}`,
  otherGroup: (group) => `wskaż jeszcze repo w grupie ${group}`,
  noRepos: 'w konfiguracji nie ma żadnego repo',
  versions: 'wersje',
  noVersions: 'to repo nie ma jeszcze żadnej wersji',
  tag: (name) => `tag ${name}`,
  branch: (name) => `gałąź ${name}`,
  unknownSize: 'wielkość nieznana',
  unknownVersions: (n, all) => `bez znanej wielkości: ${n} z ${all} wersji, w klonie nie ma treści części plików`,
  noSizes: (error) => `wielkości wersji: ${error}`,
  versionGone: 'wybranej wersji już nie ma',
  about: (repos, text) => `${repos.join(', ')}: ${text}`,

  refresh: 'odśwież',
  refreshing: 'odświeżam…',
  refreshedAt: (date) => `stan z ${formatDate(date)}`,
  neverRefreshed: 'jeszcze nie odświeżano',
  refreshFailed: 'nie udało się odświeżyć',

  theme: 'motyw',
  themes: { light: 'jasny', dark: 'ciemny' },
  colors: 'kolory',
  colorNames: {
    bg: 'tło',
    fg: 'tekst',
    muted: 'przygaszony',
    accent: 'klikalne',
    current: 'klikalne, bez skutku',
    ext1: 'rozszerzenie 1',
    ext2: 'rozszerzenie 2',
    ext3: 'rozszerzenie 3',
    ext4: 'rozszerzenie 4',
    ext5: 'rozszerzenie 5',
    added: 'grupa 2, nowsze',
    removed: 'grupa 1, starsze',
  },
  colorOf: (color, theme) => `${color}, motyw ${theme}`,
  sliders: ['odcień', 'nasycenie', 'jasność'],
  resetColors: 'przywróć domyślne',

  shortcuts: 'skróty',
  shortcutGroups: [
    { name: 'pliki', keys: [
      ['↑ ↓', 'poprzedni, następny plik'],
      ['PgUp PgDn', 'o ekran w górę, w dół'],
      ['Home End', 'pierwszy, ostatni plik'],
      ['Enter, spacja', 'zaznacz plik'],
      ['Shift + ↑ ↓', 'zaznacz kolejne pliki'],
      ['z Ctrl', 'to samo, ale odznacz'],
      ['klik, Ctrl + klik', 'zaznacz, odznacz plik, cały typ albo pliki zmienione w wersji'],
    ] },
    { name: 'wersje', keys: [
      ['↑ ↓', 'nowsza, starsza wersja'],
      ['Home End', 'najnowsza, najstarsza wersja'],
      ['Shift + ↑ ↓', 'porównaj pierwszą z ostatnią'],
      ['Enter', 'pokaż wersję i zaznacz pliki, które zmieniła'],
      ['Ctrl + Enter', 'odznacz te pliki'],
      ['spacja', 'dodaj do porównania albo usuń, a przy porównaniu grup pokaż wersję'],
      ['Shift + klik', 'to samo myszą'],
    ] },
    { name: 'wszędzie', keys: [
      ['Esc', 'wyczyść zaznaczenie plików'],
      ['B', 'ukryj albo pokaż lewą belkę'],
      ['+ −', 'wyższe, niższe paski'],
      ['0', 'domyślna wysokość pasków'],
      ['Tab', 'przejdź do następnego przycisku albo listy'],
    ] },
  ],

  fileList: 'pliki',
  extension: (extension) => `.${extension}`,
  otherExtensions: 'pozostałe',
  files: (n) => count(n, 'plik', 'pliki', 'plików'),
  added: (n) => `+${count(n, 'dodany', 'dodane', 'dodanych')}`,
  removed: (n) => `−${count(n, 'usunięty', 'usunięte', 'usuniętych')}`,
  changed: (n) => `~${count(n, 'zmieniony', 'zmienione', 'zmienionych')}`,
  onlyIn: (group, n) => `tylko w grupie ${group}: ${n}`,
  different: (n) => `różne: ${n}`,
  same: (n) => `identyczne: ${n}`,
  identical: 'identyczny',
  allIdentical: 'identyczne',
  twin: (path) => `taka sama treść: ${path}`,
  signs: { added: '+', removed: '−', changed: '~', same: '' },
  // `isComplete` is false when the size of some file is unknown.
  repoSize: (sizes, isMany = false) => `${isMany ? 'razem' : 'całe repo'}: ${sizes.map(({ bytes, isComplete }) =>
    `${isComplete ? '' : 'co najmniej '}${formatSize(bytes)}`).join(' → ')}`,
  // Copies of one file, each with { changed, existed }.
  rate: (copies) => {
    const percent = ({ changed, existed }) => {
      const rounded = existed ? Number(((changed / existed) * 100).toFixed(1)) : 0;
      return changed && !rounded ? 'poniżej 0.1%' : `${rounded}%`;
    };
    const numbers = ({ changed, existed }) => `${changed} z ${existed}`;
    return `zmieniany w ${byGroup(copies, percent)} commitów (${byGroup(copies, numbers)})`;
  },
  noHistory: 'brak historii zmian',
  touchedFiles: (n) => count(n, 'zmieniony plik', 'zmienione pliki', 'zmienionych plików'),
  unknownSizes: (n) => `bez znanej wielkości: ${count(n, 'plik', 'pliki', 'plików')}, brak treści w klonie`,
  largest: (bytes) => `największy plik: ${formatSize(bytes)}`,
  scope: 'zakres',
  scopes: { changes: 'różnice', all: 'wszystkie' },
  view: 'opisy',
  views: { names: 'tak', bars: 'nie' },
  order: 'kolejność',
  orders: { directories: 'foldery', size: 'największe', frequency: 'często zmieniane' },
  scale: 'skala',
  scales: { logarithmic: 'log₂', linear: 'liniowa' },
  lock: 'blokada',
  locks: { on: 'tak', off: 'nie' },
  noChanges: 'te wersje mają takie same pliki',
  noFiles: 'ta wersja nie ma plików',
  noContent: 'brak treści',

  selection: 'zaznaczone pliki',
  selected: (n) => `zaznaczone: ${n}`,
  copy: 'kopiuj',
  copied: 'skopiowano',
  copyByHand: 'naciśnij Ctrl+C',
  clear: 'wyczyść',
  notInVersion: 'nie ma w tej wersji',

  unknownDate: 'data nieznana',

  password: 'hasło',
  enter: 'wejdź',
  noSession: 'hasło dobre, ale przeglądarka nie przyjęła ciasteczka',

  errors: {
    bad_password: 'złe hasło',
    too_many_attempts: 'za dużo prób, odczekaj chwilę',
    not_found: 'nie ma takiej wersji albo repo',
    forbidden: 'serwer odrzucił to żądanie',
    bad_request: 'serwer nie rozumie tego żądania',
    internal: 'błąd serwera',
    network: 'brak połączenia z serwerem',
  },
};

export const errorText = (code) =>
  (Object.hasOwn(strings.errors, code) ? strings.errors[code] : strings.errors.internal);

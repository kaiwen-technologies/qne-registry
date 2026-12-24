// Display names that a reader could mistake for an official publisher's. This
// covers case, width and accent variants, invisible characters, separators and
// the common Latin, Cyrillic and Greek look-alikes. It is not full UTS #39.
const LOOKALIKES = new Map(Object.entries({
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0443': 'y', '\u0445': 'x', '\u0456': 'l',
  '\u0458': 'j', '\u0455': 's', '\u0501': 'd', '\u051b': 'q', '\u051d': 'w', '\u04bb': 'h', '\u04cf': 'l',
  '\u03b1': 'a', '\u03bf': 'o', '\u03bd': 'v', '\u03b9': 'l', '\u03ba': 'k', '\u03c1': 'p', '\u03c5': 'u',
  '\u0131': 'l', '\u0251': 'a', '\u0261': 'g', i: 'l', 1: 'l', '|': 'l', 0: 'o',
}));

export function nameSkeleton(name) {
  const folded = name.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKD')
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}\p{Z}\p{Cc}_.\p{Pd}]/gu, '');
  return Array.from(folded, (c) => LOOKALIKES.get(c) ?? c).join('');
}

/**
 * @param {{ id: string, displayName: string }[]} publishers
 * @param {string[]} officialIds
 * @returns {string[]} ids of unofficial publishers posing as official ones
 */
export function impersonators(publishers, officialIds) {
  const reserved = new Set([...officialIds, ...publishers.filter((p) => officialIds.includes(p.id)).map((p) => p.displayName)]
    .map(nameSkeleton));
  return publishers.filter((p) => !officialIds.includes(p.id) && reserved.has(nameSkeleton(p.displayName))).map((p) => p.id);
}

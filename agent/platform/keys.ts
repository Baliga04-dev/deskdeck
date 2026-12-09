// Turns "ctrl+shift+esc" into Windows virtual-key codes.

const NAMED: Record<string, number> = {
  ctrl: 0x11,
  control: 0x11,
  shift: 0x10,
  alt: 0x12,
  win: 0x5b,
  meta: 0x5b,
  cmd: 0x5b,
  super: 0x5b,
  menu: 0x5d,
  esc: 0x1b,
  escape: 0x1b,
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  space: 0x20,
  backspace: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  ins: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  printscreen: 0x2c,
  prtsc: 0x2c,
  pause: 0x13,
  capslock: 0x14,
  numlock: 0x90,
  scrolllock: 0x91,
  volumemute: 0xad,
  volumedown: 0xae,
  volumeup: 0xaf,
  medianext: 0xb0,
  mediaprev: 0xb1,
  mediaprevious: 0xb1,
  mediastop: 0xb2,
  mediaplaypause: 0xb3,
  multiply: 0x6a,
  add: 0x6b,
  subtract: 0x6d,
  decimal: 0x6e,
  divide: 0x6f,
  plus: 0xbb,
  minus: 0xbd,
  ";": 0xba,
  "=": 0xbb,
  ",": 0xbc,
  "-": 0xbd,
  ".": 0xbe,
  "/": 0xbf,
  "`": 0xc0,
  "[": 0xdb,
  "\\": 0xdc,
  "]": 0xdd,
  "'": 0xde,
};

const MAX_KEYS = 6;

function keyCode(name: string): number | undefined {
  const named = NAMED[name];
  if (named !== undefined) return named;
  if (/^[a-z]$/.test(name)) return name.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(name)) return name.charCodeAt(0);
  const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(name);
  if (f) return 0x6f + Number(f[1]);
  const num = /^(?:num|numpad)([0-9])$/.exec(name);
  if (num) return 0x60 + Number(num[1]);
  return undefined;
}

/** Parses a combo like "ctrl+shift+m". Throws with a readable message on bad input. */
export function parseCombo(combo: string): number[] {
  const parts = combo
    .toLowerCase()
    .split("+")
    .map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => p === "")) {
    throw new Error(`"${combo}" is not a key combo (write keys joined by +, e.g. "ctrl+shift+m"; use "plus" for the + key)`);
  }
  if (parts.length > MAX_KEYS) throw new Error(`"${combo}" has more than ${MAX_KEYS} keys`);
  return parts.map((p) => {
    const code = keyCode(p);
    if (code === undefined) throw new Error(`unknown key "${p}" in "${combo}"`);
    return code;
  });
}

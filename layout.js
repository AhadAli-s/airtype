const pair = (s, w = 1) => ({ name: s[0], base: s[0], shift: s[1], w });
const letter = (c) => ({ name: c, base: c, shift: c.toUpperCase(), w: 1, letter: true });
const special = (name, w) => ({ name, w, special: true });

const row1 = "`~ 1! 2@ 3# 4$ 5% 6^ 7& 8* 9( 0) -_ =+".split(" ").map((s) => pair(s));

export const LAYOUT = [
    [...row1, special("BKSP", 2)],
    [special("TAB", 1.5), ...[..."qwertyuiop"].map(letter), pair("[{"), pair("]}"), pair("\\|", 1.5)],
    [special("CAPS", 1.75), ...[..."asdfghjkl"].map(letter), pair(";:"), pair("'\""), special("ENTER", 2.25)],
    [special("LSHIFT", 2.25), ...[..."zxcvbnm"].map(letter), pair(",<"), pair(".>"), pair("/?"), special("RSHIFT", 2.75)],
    [special("SPACE", 15)],
];

export const KEY_NAMES = LAYOUT.flat().map((k) => k.name);

const TOTAL = 15;

export function keyAt(u, v) {
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const r = Math.min(Math.floor(v * LAYOUT.length), LAYOUT.length - 1);
    const x = u * TOTAL;
    let acc = 0;
    for (const key of LAYOUT[r]) {
        acc += key.w;
        if (x < acc) return key;
    }
    return LAYOUT[r][LAYOUT[r].length - 1];
}

export function cells() {
    const out = [];
    LAYOUT.forEach((row, r) => {
        let acc = 0;
        row.forEach((key) => {
            out.push({
                key,
                u0: acc / TOTAL,
                u1: (acc + key.w) / TOTAL,
                v0: r / LAYOUT.length,
                v1: (r + 1) / LAYOUT.length,
            });
            acc += key.w;
        });
    });
    return out;
}

export function charFor(key, shift, caps) {
    if (key.letter) return shift !== caps ? key.shift : key.base;
    return shift ? key.shift : key.base;
}

export function labelFor(key, shift, caps) {
    if (key.special) {
        const m = { BKSP: "del", ENTER: "enter", TAB: "tab", CAPS: "caps", LSHIFT: "shift", RSHIFT: "shift", SPACE: "space" };
        return m[key.name];
    }
    return charFor(key, shift, caps);
}

export function promptLabel(name) {
    const m = {
        BKSP: "BACKSPACE", ENTER: "ENTER", TAB: "TAB", CAPS: "CAPS LOCK",
        LSHIFT: "LEFT SHIFT", RSHIFT: "RIGHT SHIFT", SPACE: "SPACE",
    };
    return m[name] || name.toUpperCase();
}
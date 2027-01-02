// Which picture files on the PC a text names, and whether one has arrived whole. Needs no page, so test.js can check both.
// Only a drive letter starts a path. A \\server\share one is never fetched by itself, since Windows would sign in to that server.
const PATH = /(?<![\w\\/?.:])[A-Za-z]:[\\/][^<>:"|?*`\r\n\t]{0,255}?\.(?:png|jpe?g|gif|webp)(?![\w\\/-]|\.\w)/gi;
const FENCE = /^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1|(?![\s\S]))/gm;
// "C:\a\notes.txt and chart.png" is a file and a name, not one path
const TWO = /\.[a-z]{2,4}[,;)\]]? [^\\/]*$/i;

export const findPictures = (text) => [...new Set((String(text).replace(FENCE, '\n').match(PATH) || []).filter((p) => !TWO.test(p)))];

/** False while a picture is still being written. */
export function whole(b) {
  const n = b.length, is = (at, s) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));
  if (is(0, '\x89PNG')) return is(n - 8, 'IEND');
  if (is(0, '\xff\xd8')) { for (let i = n - 2; i >= Math.max(2, n - 4096); i--) if (b[i] === 0xff && b[i + 1] === 0xd9) return true; return false; }
  if (is(0, 'GIF8')) return b[n - 1] === 0x3b;
  if (is(0, 'RIFF')) return n >= 8 + (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24));
  return false;
}

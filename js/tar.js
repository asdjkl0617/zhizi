// 智子：把好幾個檔案裝進一個 .tar（不壓縮，Mac 點兩下就能解開）
//
// 為什麼用 tar 不用 zip：zip 要先把每個檔案從頭讀過一遍算檢查碼，幾 GB 要等很久。
// tar 只要在每個檔案前面加一小段標頭，影片內容原封不動接在後面，完全不用讀進記憶體。

const BLOCK = 512;
const enc = new TextEncoder();

/** 一個 512 位元組的標頭 */
function header({ name, size, mtime, type }) {
  const buf = new Uint8Array(BLOCK);
  const put = (text, at) => buf.set(enc.encode(text), at);
  const octal = (n, width) => `${Math.floor(n).toString(8).padStart(width - 1, '0')}\0`;
  put(name.slice(0, 99), 0);
  put(octal(0o644, 8), 100);
  put(octal(0, 8), 108);
  put(octal(0, 8), 116);
  // 8 GB 以上放不進八進位欄位：這裡填 0，真正的大小寫在前面的延伸標頭
  put(octal(size < 8 ** 11 ? size : 0, 12), 124);
  put(octal(mtime, 12), 136);
  put(' '.repeat(8), 148); // 算檢查碼時，這一欄當成空白
  put(type, 156);
  put('ustar\0' + '00', 257);
  const sum = buf.reduce((a, b) => a + b, 0);
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return buf;
}

const padding = (size) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK);

/** 延伸標頭的一筆資料：「長度 鍵=值\n」，長度包含它自己 */
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  const bytes = enc.encode(body).length;
  let total = bytes;
  while (String(total).length + bytes !== total) total = String(total).length + bytes;
  return `${total}${body}`;
}

/**
 * @param {File[]} files 要裝進去的檔案
 * @param {string} name 產生的檔名（含 .tar）
 * @returns {File}
 */
export function buildTar(files, name) {
  const parts = [];
  const used = new Set();
  files.forEach((file, i) => {
    // 同名的檔案解開時會互相蓋掉：第二個開始加編號
    let path = file.name;
    for (let n = 2; used.has(path); n += 1) path = file.name.replace(/(\.[^.]*)?$/, `_重複${n}$1`);
    used.add(path);
    const mtime = Math.floor((file.lastModified || Date.now()) / 1000);
    // 中文檔名和超過 8 GB 的大小都寫在延伸標頭
    const pax = enc.encode(paxRecord('path', path) + paxRecord('size', file.size));
    parts.push(header({ name: `pax-${i + 1}`, size: pax.length, mtime, type: 'x' }), pax, padding(pax.length));
    parts.push(header({ name: `file-${i + 1}`, size: file.size, mtime, type: '0' }), file, padding(file.size));
  });
  parts.push(new Uint8Array(BLOCK * 2)); // 結尾
  return new File(parts, name, { type: 'application/x-tar' });
}

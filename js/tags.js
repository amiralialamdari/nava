// Lightweight metadata readers: ID3v2 (mp3), MP4/M4A atoms, FLAC — plus MP3 duration estimation.
// Returns { title, artist, album, picture: {data, mime}, duration }

const str4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const be32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const syncsafe = (b, o) => (b[o] & 0x7f) * 2097152 + (b[o + 1] & 0x7f) * 16384 + (b[o + 2] & 0x7f) * 128 + (b[o + 3] & 0x7f);

async function bytes(file, start, end) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

function safeDecode(label, data, fatal = false) {
  try { return new TextDecoder(label, { fatal }).decode(data); } catch { return null; }
}

function decodeText(enc, data) {
  let s = '';
  if (enc === 0) {
    const high = data.some((x) => x > 0x7f);
    if (!high) s = String.fromCharCode(...data);
    else s = safeDecode('utf-8', data, true) ?? safeDecode('windows-1256', data) ?? String.fromCharCode(...data);
  } else if (enc === 1) {
    if (data[0] === 0xfe && data[1] === 0xff) s = safeDecode('utf-16be', data.subarray(2)) ?? '';
    else if (data[0] === 0xff && data[1] === 0xfe) s = safeDecode('utf-16le', data.subarray(2)) ?? '';
    else s = safeDecode('utf-16le', data) ?? '';
  } else if (enc === 2) s = safeDecode('utf-16be', data) ?? '';
  else s = safeDecode('utf-8', data) ?? '';
  return s;
}

function cleanText(s) {
  if (!s) return '';
  s = s.replace(/^﻿/, '');
  const parts = s.split('\u0000').map((x) => x.trim()).filter(Boolean);
  return (parts[0] || '').trim();
}

function unsync(buf) {
  const out = new Uint8Array(buf.length);
  let j = 0;
  for (let i = 0; i < buf.length; i++) {
    out[j++] = buf[i];
    if (buf[i] === 0xff && buf[i + 1] === 0x00) i++;
  }
  return out.subarray(0, j);
}

function findTerm(b, start, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = start; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [i, 2];
  } else {
    for (let i = start; i < b.length; i++) if (b[i] === 0) return [i, 1];
  }
  return [-1, 0];
}

function parseAPIC(d, v22) {
  const enc = d[0];
  let p = 1;
  let mime;
  if (v22) {
    const fmt = String.fromCharCode(d[1], d[2], d[3]).toLowerCase();
    mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
    p = 4;
  } else {
    const [e] = findTerm(d, 1, 0);
    if (e < 0) return null;
    mime = String.fromCharCode(...d.subarray(1, e)).toLowerCase() || 'image/jpeg';
    if (!mime.includes('/')) mime = 'image/' + (mime === 'png' ? 'png' : 'jpeg');
    p = e + 1;
  }
  const type = d[p];
  p += 1;
  const [e, w] = findTerm(d, p, enc);
  if (e < 0) return null;
  p = e + w;
  const data = d.slice(p);
  if (data.length < 100) return null;
  return { data, mime, type };
}

async function readID3(file) {
  const h = await bytes(file, 0, 10);
  if (!(h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33)) return null;
  const ver = h[3];
  const flags = h[5];
  const size = syncsafe(h, 6);
  let buf = await bytes(file, 10, 10 + size);
  if (flags & 0x80 && ver < 4) buf = unsync(buf);
  let pos = 0;
  if (flags & 0x40) {
    if (ver === 3) pos = be32(buf, 0) + 4;
    else if (ver === 4) pos = syncsafe(buf, 0);
  }
  const out = { tagSize: 10 + size + (flags & 0x10 ? 10 : 0) };
  const idLen = ver === 2 ? 3 : 4;
  const hdr = ver === 2 ? 6 : 10;
  while (pos + hdr <= buf.length) {
    const id = String.fromCharCode(...buf.subarray(pos, pos + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    const fsize = ver === 2 ? (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5]
      : ver === 4 ? syncsafe(buf, pos + 4) : be32(buf, pos + 4);
    const fflags = ver === 2 ? 0 : (buf[pos + 8] << 8) | buf[pos + 9];
    const start = pos + hdr;
    pos = start + fsize;
    if (fsize <= 0 || start + fsize > buf.length) { if (fsize <= 0) continue; else break; }
    let d = buf.subarray(start, start + fsize);
    if (ver === 3 && fflags & 0xc0) continue; // compressed / encrypted
    if (ver === 4) {
      if (fflags & 0x0c) continue;
      if (fflags & 0x40) d = d.subarray(1);
      if (fflags & 0x02) d = unsync(d);
      if (fflags & 0x01) d = d.subarray(4);
    }
    const text = () => cleanText(decodeText(d[0], d.subarray(1)));
    switch (id) {
      case 'TIT2': case 'TT2': out.title = text(); break;
      case 'TPE1': case 'TP1': out.artist = text(); break;
      case 'TPE2': case 'TP2': out.albumArtist = text(); break;
      case 'TALB': case 'TAL': out.album = text(); break;
      case 'APIC': case 'PIC': {
        const pic = parseAPIC(d, ver === 2);
        if (pic && (!out.picture || pic.type === 3)) out.picture = pic;
        break;
      }
    }
  }
  return out;
}

// ---------- MP3 duration ----------
const BR = {
  '1': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
  '2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
};
const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

async function mp3Duration(file, offset) {
  const b = await bytes(file, offset, Math.min(file.size, offset + 65536));
  for (let i = 0; i + 4 < b.length; i++) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) continue;
    const verBits = (b[i + 1] >> 3) & 3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    const layer = (b[i + 1] >> 1) & 3; // 1 = layer III
    if (verBits === 1 || layer !== 1) continue;
    const brIdx = b[i + 2] >> 4;
    const srIdx = (b[i + 2] >> 2) & 3;
    if (brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
    const bitrate = BR[verBits === 3 ? '1' : '2'][brIdx] * 1000;
    const sr = SR[verBits][srIdx];
    const mono = (b[i + 3] >> 6) === 3;
    const spf = verBits === 3 ? 1152 : 576;
    const xo = i + 4 + (verBits === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17));
    const tag = xo + 8 <= b.length ? str4(b, xo) : '';
    if (tag === 'Xing' || tag === 'Info') {
      const fl = be32(b, xo + 4);
      if (fl & 1) return (be32(b, xo + 8) * spf) / sr;
    }
    const vo = i + 4 + 32;
    if (vo + 18 <= b.length && str4(b, vo) === 'VBRI') return (be32(b, vo + 14) * spf) / sr;
    return ((file.size - offset - i) * 8) / bitrate;
  }
  return 0;
}

// ---------- MP4 / M4A ----------
async function readMP4(file) {
  const h = await bytes(file, 4, 8);
  if (str4(h, 0) !== 'ftyp') return null;
  let off = 0;
  let moov = null;
  while (off + 8 <= file.size) {
    const hb = await bytes(file, off, off + 16);
    let size = be32(hb, 0);
    const type = str4(hb, 4);
    let hdr = 8;
    if (size === 1) { size = be32(hb, 8) * 4294967296 + be32(hb, 12); hdr = 16; }
    else if (size === 0) size = file.size - off;
    if (size < 8) break;
    if (type === 'moov') { moov = await bytes(file, off + hdr, off + size); break; }
    off += size;
  }
  if (!moov) return {};
  const out = {};
  const walk = (s, e, cb) => {
    let p = s;
    while (p + 8 <= e) {
      let size = be32(moov, p);
      const type = str4(moov, p + 4);
      let hdr = 8;
      if (size === 1) { size = be32(moov, p + 8) * 4294967296 + be32(moov, p + 12); hdr = 16; }
      else if (size === 0) size = e - p;
      if (size < 8 || p + size > e) break;
      cb(type, p + hdr, p + size);
      p += size;
    }
  };
  const utf8 = (s, e) => safeDecode('utf-8', moov.subarray(s, e)) || '';
  walk(0, moov.length, (t, s, e) => {
    if (t === 'mvhd') {
      const v = moov[s];
      const ts = v === 1 ? be32(moov, s + 20) : be32(moov, s + 12);
      const du = v === 1 ? be32(moov, s + 24) * 4294967296 + be32(moov, s + 28) : be32(moov, s + 16);
      if (ts) out.duration = du / ts;
    }
    if (t !== 'udta') return;
    walk(s, e, (t2, s2, e2) => {
      if (t2 !== 'meta') return;
      const start = str4(moov, s2 + 4) === 'hdlr' ? s2 : s2 + 4;
      walk(start, e2, (t3, s3, e3) => {
        if (t3 !== 'ilst') return;
        walk(s3, e3, (key, s4, e4) => {
          walk(s4, e4, (dt, s5, e5) => {
            if (dt !== 'data') return;
            const kind = be32(moov, s5) & 0xffffff;
            const vs = s5 + 8;
            switch (key) {
              case '©nam': out.title = cleanText(utf8(vs, e5)); break;
              case '©ART': out.artist = cleanText(utf8(vs, e5)); break;
              case 'aART': out.albumArtist = cleanText(utf8(vs, e5)); break;
              case '©alb': out.album = cleanText(utf8(vs, e5)); break;
              case 'covr':
                if (!out.picture) out.picture = { data: moov.slice(vs, e5), mime: kind === 14 ? 'image/png' : 'image/jpeg' };
                break;
            }
          });
        });
      });
    });
  });
  return out;
}

// ---------- FLAC ----------
async function readFLAC(file) {
  const sig = await bytes(file, 0, 4);
  if (str4(sig, 0) !== 'fLaC') return null;
  const out = {};
  let p = 4;
  for (let n = 0; n < 64 && p + 4 <= file.size; n++) {
    const h = await bytes(file, p, p + 4);
    const last = h[0] & 0x80;
    const type = h[0] & 0x7f;
    const len = (h[1] << 16) | (h[2] << 8) | h[3];
    const s = p + 4;
    if (type === 0 || type === 4 || type === 6) {
      const b = await bytes(file, s, s + len);
      if (type === 0) {
        const sr = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4);
        const total = (b[13] & 0x0f) * 4294967296 + be32(b, 14);
        if (sr) out.duration = total / sr;
      } else if (type === 4) {
        let q = 0;
        q += 4 + le32(b, q);
        const count = le32(b, q); q += 4;
        for (let i = 0; i < count && q + 4 <= b.length; i++) {
          const l = le32(b, q); q += 4;
          const kv = safeDecode('utf-8', b.subarray(q, q + l)) || ''; q += l;
          const eq = kv.indexOf('=');
          if (eq < 0) continue;
          const k = kv.slice(0, eq).toUpperCase();
          const v = kv.slice(eq + 1).trim();
          if (k === 'TITLE' && !out.title) out.title = v;
          else if (k === 'ARTIST' && !out.artist) out.artist = v;
          else if (k === 'ALBUM' && !out.album) out.album = v;
          else if (k === 'ALBUMARTIST' && !out.albumArtist) out.albumArtist = v;
        }
      } else if (type === 6 && !out.picture) {
        let q = 4;
        const ml = be32(b, q); q += 4;
        const mime = String.fromCharCode(...b.subarray(q, q + ml)) || 'image/jpeg'; q += ml;
        const dl = be32(b, q); q += 4 + dl + 16;
        const pl = be32(b, q); q += 4;
        out.picture = { data: b.slice(q, q + pl), mime };
      }
    }
    p = s + len;
    if (last) break;
  }
  return out;
}

function fromFileName(name) {
  let base = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  base = base.replace(/^\d{1,3}\s*[-.]\s+/, '');
  const m = base.split(/\s+[-–—]\s+/);
  if (m.length >= 2) return { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() };
  return { title: base };
}

function audioElementDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    let finished = false;
    const end = (v) => {
      if (finished) return;
      finished = true;
      URL.revokeObjectURL(url);
      a.removeAttribute('src');
      resolve(Number.isFinite(v) ? v : 0);
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () => end(a.duration);
    a.onerror = () => end(0);
    setTimeout(() => end(0), 2500);
    a.src = url;
  });
}

export async function readMetadata(file) {
  let tags = {};
  const name = file.name || '';
  const ext = (name.split('.').pop() || '').toLowerCase();
  try {
    if (ext === 'm4a' || ext === 'mp4' || ext === 'aac' || ext === 'alac' || ext === 'm4b') tags = (await readMP4(file)) || {};
    else if (ext === 'flac') tags = (await readFLAC(file)) || {};
    else {
      const id3 = await readID3(file);
      if (id3) tags = id3;
      if (ext === 'mp3' || id3) tags.duration = await mp3Duration(file, id3 ? id3.tagSize : 0);
      if (!id3 && !tags.duration) {
        const mp4 = await readMP4(file).catch(() => null);
        if (mp4) tags = mp4;
      }
    }
  } catch (e) {
    console.warn('tag read failed', name, e);
  }
  if (!tags.duration) tags.duration = await audioElementDuration(file);
  const fn = fromFileName(name);
  return {
    title: tags.title || fn.title || 'بدون نام',
    artist: tags.artist || tags.albumArtist || fn.artist || 'هنرمند ناشناس',
    album: tags.album || '',
    picture: tags.picture || null,
    duration: tags.duration || 0,
  };
}

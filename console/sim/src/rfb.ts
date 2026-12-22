// A very small VNC (RFB 3.8) server, spoken over a WebSocket. It shows a login prompt and echoes typing,
// which is enough to prove that the browser's screen and keyboard are connected end to end.
import { createCipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import type { WebSocket } from 'ws';
import { GLYPH_H, GLYPH_W, glyph } from './font.js';

export const WIDTH = 640;
export const HEIGHT = 400;
const SCALE = 2;
const CELL_W = (GLYPH_W + 1) * SCALE;
const CELL_H = (GLYPH_H + 3) * SCALE;
const COLS = Math.floor(WIDTH / CELL_W);
const ROWS = Math.floor(HEIGHT / CELL_H);

/**
 * VNC authentication: the challenge is encrypted with single DES, keyed by the password with each byte's
 * bits reversed. Node's OpenSSL has no single DES, but 3DES with the same key three times is identical.
 */
export function vncResponse(password: string, challenge: Buffer): Buffer {
  const key = Buffer.alloc(8);
  Buffer.from(password, 'latin1').copy(key, 0, 0, 8);
  for (let i = 0; i < 8; i++) {
    let b = key[i] as number;
    let r = 0;
    for (let bit = 0; bit < 8; bit++) {
      r = (r << 1) | (b & 1);
      b >>= 1;
    }
    key[i] = r;
  }
  const cipher = createCipheriv('des-ede3-ecb', Buffer.concat([key, key, key]), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(challenge), cipher.final()]);
}

interface PixelFormat {
  bytes: number;
  bigEndian: boolean;
  max: [number, number, number];
  shift: [number, number, number];
}

const DEFAULT_FORMAT: PixelFormat = { bytes: 4, bigEndian: false, max: [255, 255, 255], shift: [16, 8, 0] };

function serverInit(name: string): Buffer {
  const title = Buffer.from(name);
  const b = Buffer.alloc(24 + title.length);
  b.writeUInt16BE(WIDTH, 0);
  b.writeUInt16BE(HEIGHT, 2);
  b.set([32, 24, 0, 1], 4); // bits per pixel, depth, little endian, true colour
  b.writeUInt16BE(255, 8);
  b.writeUInt16BE(255, 10);
  b.writeUInt16BE(255, 12);
  b.set([16, 8, 0], 14);
  b.writeUInt32BE(title.length, 20);
  title.copy(b, 24);
  return b;
}

class Terminal {
  readonly lines: string[] = ['cloud console simulator', '', 'login: '];
  type(keysym: number): number {
    const last = this.lines.length - 1;
    const current = this.lines[last] as string;
    if (keysym === 0xff08) {
      if (current !== 'login: ') this.lines[last] = current.slice(0, -1);
    } else if (keysym === 0xff0d) {
      this.lines.push('login: ');
      if (this.lines.length > ROWS) {
        this.lines.shift();
        return 0;
      }
      return last + 1;
    } else if (keysym >= 32 && keysym <= 126) {
      if (current.length < COLS) this.lines[last] = current + String.fromCharCode(keysym);
    } else {
      return -1;
    }
    return last;
  }
}

export function serveRfb(ws: WebSocket, password: string, name: string): void {
  let buffer = Buffer.alloc(0);
  let state: 'version' | 'security' | 'response' | 'init' | 'ready' = 'version';
  const challenge = randomBytes(16);
  const term = new Terminal();
  let format = DEFAULT_FORMAT;
  let pending = false; // the client asked for an update and is waiting for something to change
  let dirty: [number, number] | null = [0, HEIGHT];

  const send = (b: Buffer) => {
    if (ws.readyState === ws.OPEN) ws.send(b);
  };

  const render = (y0: number, y1: number): Buffer => {
    const w = WIDTH;
    const pixels = Buffer.alloc(w * (y1 - y0) * format.bytes);
    const colour = (rgb: [number, number, number]) =>
      rgb.reduce((acc, v, i) => acc + Math.round((v * (format.max[i] as number)) / 255) * 2 ** (format.shift[i] as number), 0);
    const put = (x: number, y: number, value: number) => {
      const at = ((y - y0) * w + x) * format.bytes;
      if (format.bytes === 4) format.bigEndian ? pixels.writeUInt32BE(value >>> 0, at) : pixels.writeUInt32LE(value >>> 0, at);
      else if (format.bytes === 2) format.bigEndian ? pixels.writeUInt16BE(value, at) : pixels.writeUInt16LE(value, at);
      else pixels[at] = value;
    };
    const fg = colour([220, 220, 220]);
    const bg = colour([16, 20, 28]);
    for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) put(x, y, bg);
    for (let row = Math.floor(y0 / CELL_H); row * CELL_H < y1 && row < term.lines.length; row++) {
      const line = term.lines[row] as string;
      // The extra "_" is the cursor.
      const text = row === term.lines.length - 1 ? `${line}_` : line;
      for (let col = 0; col < Math.min(text.length, COLS); col++) {
        const cols = glyph(text.charCodeAt(col));
        for (let gx = 0; gx < GLYPH_W * SCALE; gx++) {
          for (let gy = 0; gy < GLYPH_H * SCALE; gy++) {
            const y = row * CELL_H + gy;
            if (y >= y0 && y < y1 && ((cols[Math.floor(gx / SCALE)] as number) >> Math.floor(gy / SCALE)) & 1) {
              put(col * CELL_W + gx, y, fg);
            }
          }
        }
      }
    }
    return pixels;
  };

  const flush = () => {
    if (!pending || !dirty) return;
    const [y0, y1] = dirty;
    dirty = null;
    pending = false;
    const head = Buffer.alloc(16);
    head.writeUInt16BE(1, 2); // one rectangle
    head.writeUInt16BE(0, 4);
    head.writeUInt16BE(y0, 6);
    head.writeUInt16BE(WIDTH, 8);
    head.writeUInt16BE(y1 - y0, 10);
    head.writeInt32BE(0, 12); // Raw encoding
    send(Buffer.concat([head, render(y0, y1)]));
  };

  const markDirty = (y0: number, y1: number) => {
    dirty = dirty ? [Math.min(dirty[0], y0), Math.max(dirty[1], y1)] : [y0, y1];
  };

  const take = (n: number): Buffer => {
    const out = buffer.subarray(0, n);
    buffer = buffer.subarray(n);
    return out;
  };

  /** Handles one message from the buffer; false when more bytes are needed. */
  const step = (): boolean => {
    if (state === 'version') {
      if (buffer.length < 12) return false;
      take(12);
      send(Buffer.from([1, 2])); // one security type: VNC authentication
      state = 'security';
    } else if (state === 'security') {
      if (buffer.length < 1) return false;
      if (take(1)[0] !== 2) return ws.close(), false;
      send(challenge);
      state = 'response';
    } else if (state === 'response') {
      if (buffer.length < 16) return false;
      if (!timingSafeEqual(take(16), vncResponse(password, challenge))) {
        const reason = Buffer.from('Authentication failed');
        const b = Buffer.alloc(8);
        b.writeUInt32BE(1, 0);
        b.writeUInt32BE(reason.length, 4);
        send(Buffer.concat([b, reason]));
        ws.close();
        return false;
      }
      send(Buffer.alloc(4));
      state = 'init';
    } else if (state === 'init') {
      if (buffer.length < 1) return false;
      take(1);
      send(serverInit(name));
      state = 'ready';
    } else {
      if (buffer.length < 1) return false;
      const type = buffer[0] as number;
      if (type === 0) {
        if (buffer.length < 20) return false;
        const m = take(20);
        format = {
          bytes: (m[4] as number) / 8,
          bigEndian: m[6] === 1,
          max: [m.readUInt16BE(8), m.readUInt16BE(10), m.readUInt16BE(12)],
          shift: [m[14] as number, m[15] as number, m[16] as number],
        };
        markDirty(0, HEIGHT);
      } else if (type === 2) {
        if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt16BE(2) * 4) return false;
        take(4 + buffer.readUInt16BE(2) * 4);
      } else if (type === 3) {
        if (buffer.length < 10) return false;
        if (take(10)[1] === 0) markDirty(0, HEIGHT);
        pending = true;
        flush();
      } else if (type === 4) {
        if (buffer.length < 8) return false;
        const m = take(8);
        if (m[1] === 1) {
          const row = term.type(m.readUInt32BE(4));
          if (row === 0 && m.readUInt32BE(4) === 0xff0d) markDirty(0, HEIGHT);
          else if (row >= 0) markDirty(Math.max(0, row - 1) * CELL_H, Math.min(HEIGHT, (row + 1) * CELL_H));
          flush();
        }
      } else if (type === 5) {
        if (buffer.length < 6) return false;
        take(6);
      } else if (type === 6) {
        if (buffer.length < 8 || buffer.length < 8 + buffer.readUInt32BE(4)) return false;
        take(8 + buffer.readUInt32BE(4));
      } else if (type === 251) {
        // SetDesktopSize: the fake screen has one size, so ignore it.
        if (buffer.length < 8 || buffer.length < 8 + (buffer[6] as number) * 16) return false;
        take(8 + (buffer[6] as number) * 16);
      } else {
        ws.close();
        return false;
      }
    }
    return true;
  };

  ws.on('message', (data) => {
    buffer = Buffer.concat([buffer, data as Buffer]);
    if (buffer.length > 1 << 20) return ws.terminate();
    while (step());
  });
  ws.on('error', () => ws.terminate());
  send(Buffer.from('RFB 003.008\n'));
}

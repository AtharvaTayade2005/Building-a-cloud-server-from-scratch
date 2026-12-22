import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startSim, vncResponse, type Sim } from '../src/index.js';

let sim: Sim;
beforeEach(async () => {
  sim = await startSim({ otherMs: 5 });
  sim.control.patch(5000, { pool: 'console', status: 'running' });
});
afterEach(() => sim.stop());

const auth = () => ({ authorization: `PVEAPIToken=${sim.tokenId}=${sim.tokenSecret}` });

async function proxy() {
  const res = await fetch(`${sim.apiUrl}/api2/json/nodes/pve1/qemu/5000/vncproxy`, { method: 'POST', headers: auth() });
  return ((await res.json()) as { data: { port: string; ticket: string; password: string } }).data;
}

function open(p: { port: string; ticket: string }) {
  const url = `${sim.apiUrl.replace('http', 'ws')}/api2/json/nodes/pve1/qemu/5000/vncwebsocket?port=${p.port}&vncticket=${encodeURIComponent(p.ticket)}`;
  const ws = new WebSocket(url, 'binary', { headers: auth() });
  let buffer = Buffer.alloc(0);
  let wake = () => {};
  ws.on('message', (d) => {
    buffer = Buffer.concat([buffer, d as Buffer]);
    wake();
  });
  const read = async (n: number) => {
    while (buffer.length < n) await new Promise<void>((r) => (wake = r));
    const out = buffer.subarray(0, n);
    buffer = buffer.subarray(n);
    return out;
  };
  return { ws, read };
}

async function handshake(password: string) {
  const { ws, read } = open(await proxy());
  expect((await read(12)).toString()).toBe('RFB 003.008\n');
  ws.send(Buffer.from('RFB 003.008\n'));
  expect([...(await read(2))]).toEqual([1, 2]);
  ws.send(Buffer.from([2]));
  ws.send(vncResponse(password, await read(16)));
  return { ws, read, result: (await read(4)).readUInt32BE(0) };
}

describe('VNC server', () => {
  it('accepts the right password, shows a screen and echoes typing', async () => {
    const p = await proxy();
    const { ws, read } = open(p);
    await read(12);
    ws.send(Buffer.from('RFB 003.008\n'));
    await read(2);
    ws.send(Buffer.from([2]));
    ws.send(vncResponse(p.password, await read(16)));
    expect((await read(4)).readUInt32BE(0)).toBe(0);
    ws.send(Buffer.from([1]));
    const init = await read(24);
    expect([init.readUInt16BE(0), init.readUInt16BE(2)]).toEqual([640, 400]);
    await read(init.readUInt32BE(20));

    const request = (incremental: number) => ws.send(Buffer.from([3, incremental, 0, 0, 0, 0, 2, 128, 1, 144]));
    const frame = async () => {
      const head = await read(16);
      return { y: head.readUInt16BE(6), pixels: await read(640 * head.readUInt16BE(10) * 4) };
    };
    request(0);
    const first = await frame();
    expect(first.pixels.length).toBe(640 * 400 * 4);
    request(1);
    ws.send(Buffer.from([4, 1, 0, 0, 0, 0, 0, 'h'.charCodeAt(0)]));
    const second = await frame();
    const same = first.pixels.subarray(second.y * 640 * 4, second.y * 640 * 4 + second.pixels.length);
    expect(second.pixels.equals(same)).toBe(false);
    ws.close();
  });

  it('rejects a wrong password', async () => {
    const { result, ws } = await handshake('wrong-pw');
    expect(result).toBe(1);
    ws.close();
  });

  it('allows a ticket to be used once', async () => {
    const p = await proxy();
    const first = open(p);
    await first.read(12);
    const second = open(p);
    await expect(new Promise((_, reject) => second.ws.on('error', reject))).rejects.toThrow('401');
    first.ws.close();
  });

  it('closes the screen when the VM stops', async () => {
    const { ws, read } = open(await proxy());
    await read(12);
    const closed = new Promise((r) => ws.on('close', r));
    sim.control.patch(5000, { status: 'stopped' });
    await closed;
  });
});

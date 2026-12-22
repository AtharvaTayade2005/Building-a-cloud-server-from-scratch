// A browser-like client for the VM screen, including just enough of the VNC protocol to log in and type.
import { vncResponse } from '@console/sim';
import WebSocket from 'ws';
import { waitFor, type Client, type Stack } from './helpers.js';

export class Screen {
  readonly texts: string[] = [];
  password = '';
  closed?: { code: number; reason: string };
  /** HTTP status if the upgrade was refused. */
  refused?: number;
  private buffer = Buffer.alloc(0);

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      if (isBinary) this.buffer = Buffer.concat([this.buffer, data as Buffer]);
      else {
        this.texts.push(String(data));
        this.password = (JSON.parse(String(data)) as { password: string }).password;
      }
    });
    ws.on('close', (code, reason) => (this.closed = { code, reason: String(reason) }));
    ws.on('unexpected-response', (req, res) => {
      this.refused = res.statusCode;
      req.destroy();
    });
    ws.on('error', () => {});
  }

  async read(n: number): Promise<Buffer> {
    await waitFor(() => this.buffer.length >= n || this.closed, () => `${n} screen bytes`);
    if (this.buffer.length < n) throw new Error(`screen closed: ${this.closed?.code}`);
    const out = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  get available(): number {
    return this.buffer.length;
  }

  send(bytes: number[] | Buffer): void {
    this.ws.send(Buffer.from(bytes as number[]));
  }

  async ready(): Promise<this> {
    await waitFor(() => this.password, () => 'the screen to be ready');
    return this;
  }

  async handshake(): Promise<this> {
    await this.ready();
    await this.read(12);
    this.send(Buffer.from('RFB 003.008\n'));
    await this.read(2);
    this.send([2]);
    this.send(vncResponse(this.password, await this.read(16)));
    if ((await this.read(4)).readUInt32BE(0) !== 0) throw new Error('VNC login failed');
    this.send([1]);
    const init = await this.read(24);
    await this.read(init.readUInt32BE(20));
    return this;
  }

  requestUpdate(incremental: 0 | 1): void {
    this.send([3, incremental, 0, 0, 0, 0, 2, 128, 1, 144]);
  }

  async frame(): Promise<{ y: number; pixels: Buffer }> {
    const head = await this.read(16);
    return { y: head.readUInt16BE(6), pixels: await this.read(640 * head.readUInt16BE(10) * 4) };
  }

  async closeCode(): Promise<number> {
    return (await waitFor(() => this.closed, () => 'the screen to close', 1000)).code;
  }
}

export async function ticket(client: Client, vmId: string): Promise<string> {
  const res = await client.post<{ ticket: string }>(`/api/vms/${vmId}/console-ticket`);
  if (res.status !== 201) throw new Error(`no ticket: ${res.text}`);
  return res.body.ticket;
}

export function connect(stack: Stack, vmId: string, t: string, cookie: string, origin: string | null = stack.origin): Screen {
  const url = `${stack.url.replace('http', 'ws')}/api/vms/${vmId}/console`;
  return new Screen(
    new WebSocket(url, ['console.v1', `ticket.${t}`], {
      headers: { ...(cookie ? { cookie } : {}), ...(origin === null ? {} : { origin }) },
    }),
  );
}

export const openScreen = async (stack: Stack, client: Client, vmId: string) =>
  connect(stack, vmId, await ticket(client, vmId), client.cookie);

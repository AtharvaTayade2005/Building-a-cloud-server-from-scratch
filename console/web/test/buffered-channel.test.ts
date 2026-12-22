import { expect, test } from 'vitest';
import { BufferedChannel, type SocketLike } from '../src/vnc/buffered-channel.ts';

function fakeSocket() {
  const sent: unknown[] = [];
  const socket: SocketLike = {
    binaryType: 'blob', protocol: 'console.v1', readyState: 1,
    send: (d) => sent.push(d), close: () => {},
    onopen: null, onmessage: null, onerror: null, onclose: null,
  };
  const receive = (n: number) => socket.onmessage!({ data: n } as MessageEvent);
  return { socket, receive, sent };
}

test('frames that arrive before noVNC listens are kept, in order, and not delivered during its constructor', async () => {
  const { socket, receive } = fakeSocket();
  const channel = new BufferedChannel(socket);
  receive(1);
  receive(2);
  const got: number[] = [];
  channel.onmessage = (e) => got.push(e.data as number);
  expect(got).toEqual([]); // still "inside the constructor"
  receive(3);
  await Promise.resolve();
  receive(4);
  expect(got).toEqual([1, 2, 3, 4]);
});

test('looks like an open binary WebSocket to noVNC', () => {
  const { socket, sent } = fakeSocket();
  const channel = new BufferedChannel(socket);
  expect(channel.binaryType).toBe('arraybuffer');
  expect(channel.readyState).toBe(1);
  channel.send('x');
  expect(sent).toEqual(['x']);
  for (const name of ['send', 'close', 'binaryType', 'onerror', 'onmessage', 'onopen', 'protocol', 'readyState']) {
    expect(name in channel, name).toBe(true);
  }
});

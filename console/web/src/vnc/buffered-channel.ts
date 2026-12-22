/**
 * Our server first sends a small "ready" message with the one-time VNC password, and VNC data straight after it.
 * noVNC can only be created once we have the password, so data arriving in between would be lost.
 * This wrapper keeps those frames, in order, until noVNC is listening.
 */
export interface SocketLike {
  binaryType: BinaryType;
  readonly protocol: string;
  readonly readyState: number;
  send(data: BufferSource | string): void;
  close(code?: number, reason?: string): void;
  onopen: ((e: Event) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: Event) => void) | null;
  onclose: ((e: CloseEvent) => void) | null;
}

export class BufferedChannel {
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  #socket: SocketLike;
  #held: MessageEvent[] = [];
  #listener: ((e: MessageEvent) => void) | null = null;
  #flushing = false;

  constructor(socket: SocketLike) {
    this.#socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onmessage = (e) => {
      this.#held.push(e);
      this.#flush();
    };
    socket.onerror = (e) => this.onerror?.(e);
    socket.onclose = (e) => this.onclose?.(e);
  }

  get onmessage(): ((e: MessageEvent) => void) | null {
    return this.#listener;
  }
  set onmessage(fn: ((e: MessageEvent) => void) | null) {
    this.#listener = fn;
    // noVNC sets this inside its constructor. Deliver after the constructor has finished.
    queueMicrotask(() => this.#flush());
  }

  #flush(): void {
    if (this.#flushing) return;
    this.#flushing = true;
    try {
      while (this.#listener && this.#held.length > 0) this.#listener(this.#held.shift()!);
    } finally {
      this.#flushing = false;
    }
  }

  get binaryType(): BinaryType { return this.#socket.binaryType; }
  set binaryType(type: BinaryType) { this.#socket.binaryType = type; }
  get protocol(): string { return this.#socket.protocol; }
  get readyState(): number { return this.#socket.readyState; }
  send(data: BufferSource | string): void { this.#socket.send(data); }
  close(code?: number, reason?: string): void { this.#socket.close(code, reason); }
}

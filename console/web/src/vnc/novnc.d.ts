// noVNC ships without types. Only what we use is described here.
declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: unknown, options?: { credentials?: { password?: string }; shared?: boolean });
    scaleViewport: boolean;
    background: string;
    focusOnConnect: boolean;
    disconnect(): void;
    focus(): void;
    sendCtrlAltDel(): void;
  }
}

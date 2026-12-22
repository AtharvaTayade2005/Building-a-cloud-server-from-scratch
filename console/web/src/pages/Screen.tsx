import RFB from '@novnc/novnc';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api.ts';
import { Alert, ErrorAlert } from '../components/Alert.tsx';
import { BufferedChannel } from '../vnc/buffered-channel.ts';

/** Our server's own close codes: why the screen ended. */
const CLOSED: Record<number, string> = {
  1001: 'The console server is restarting.',
  4401: 'Your access has ended. Log in again.',
  4408: 'The screen was idle for a long time, so it was closed.',
  4409: 'The screen reached its time limit. You can open it again.',
  4410: 'The VM has stopped.',
  4500: "Proxmox didn't open the screen.",
};

type Status = { at: 'connecting' } | { at: 'open' } | { at: 'closed'; why: string } | { at: 'refused'; error: ApiError };

export default function Screen() {
  const { id = '' } = useParams();
  const [name, setName] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>({ at: 'connecting' });
  const area = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);

  useEffect(() => {
    let left = false;
    let socket: WebSocket | undefined;
    setStatus({ at: 'connecting' });

    async function open() {
      const [vm, { ticket }] = await Promise.all([api.vm(id), api.consoleTicket(id)]);
      if (left) return;
      setName(vm.name);
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      // The one-time ticket travels as a "subprotocol", not in the address, so it can't end up in a log of addresses.
      socket = new WebSocket(`${scheme}://${location.host}/api/vms/${encodeURIComponent(id)}/console`, ['console.v1', `ticket.${ticket}`]);
      const closed = (event: CloseEvent) => {
        rfb.current = null;
        if (!left) setStatus({ at: 'closed', why: CLOSED[event.code] ?? 'The connection to the screen was lost.' });
      };
      socket.onclose = closed;
      socket.onmessage = (event) => {
        const ready = JSON.parse(String(event.data)) as { type: string; password: string };
        const channel = new BufferedChannel(socket!);
        const view = new RFB(area.current!, channel, { credentials: { password: ready.password } });
        // noVNC replaces the channel's handlers, so listen on the socket itself as well.
        socket!.addEventListener('close', closed);
        view.scaleViewport = true;
        view.background = 'transparent';
        view.addEventListener('connect', () => { setStatus({ at: 'open' }); view.focus(); });
        rfb.current = view;
      };
    }
    open().catch((error: unknown) => {
      if (!(error instanceof ApiError)) throw error;
      if (!left) setStatus({ at: 'refused', error });
    });

    return () => {
      left = true;
      rfb.current?.disconnect();
      rfb.current = null;
      socket?.close();
      area.current?.replaceChildren();
    };
  }, [id, attempt]);

  const ended = status.at === 'closed' || status.at === 'refused';
  return (
    <div className="screen" ref={page}>
      <header>
        <Link to={`/vms/${id}`}>Back to VM</Link>
        <h1>{name || 'VM screen'}</h1>
        <span role="status">{status.at === 'connecting' ? 'Connecting…' : status.at === 'open' ? 'Connected' : 'Closed'}</span>
        <div className="actions">
          <button disabled={status.at !== 'open'} onClick={() => { rfb.current?.sendCtrlAltDel(); rfb.current?.focus(); }}>Send Ctrl+Alt+Del</button>
          <button onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : page.current?.requestFullscreen())}>Full screen</button>
        </div>
      </header>
      {ended && (
        <div className="screen-ended">
          {status.at === 'refused' ? <ErrorAlert error={status.error} /> : <Alert title="Screen closed"><p>{status.why} The VM itself isn't affected.</p></Alert>}
          <button className="primary" onClick={() => setAttempt((n) => n + 1)}>Open again</button>
        </div>
      )}
      <div className="screen-area" ref={area} hidden={ended} />
    </div>
  );
}

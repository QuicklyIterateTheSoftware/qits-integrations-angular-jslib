import {
  agentTerminalSocketUrl,
  ReconnectingSocket,
  TERMINAL_BACKOFF_MS,
  TerminalSocket,
  type TerminalWebSocketLike,
} from './public-api';

class FakeSocket implements TerminalWebSocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = 0;
  closedByClient = false;
  readonly sent: string[] = [];

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closedByClient = true;
    this.readyState = 3;
  }

  connect(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  deliver(text: string): void {
    this.onmessage?.(new MessageEvent<string>('message', { data: text }));
  }

  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code }));
  }
}

describe('TerminalSocket (@qits/angular/terminal)', () => {
  let sockets: FakeSocket[];
  let terminals: TerminalSocket[];
  const open = (url: string) => {
    const socket = new FakeSocket(url);
    sockets.push(socket);
    return socket;
  };

  beforeEach(() => {
    sockets = [];
    terminals = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    terminals.forEach((terminal) => terminal.close());
    vi.useRealTimers();
  });

  const attach = () => {
    const terminal = new TerminalSocket('ws://host/workspaces/agent/a1/tui', open, document);
    terminals.push(terminal);
    terminal.connect();
    return terminal;
  };

  it('tells the PTY its size on open, so it is never an 80x24 guess', () => {
    const terminal = attach();
    terminal.resize(120, 40);
    sockets[0].connect();
    expect(sockets[0].sent).toContain(JSON.stringify({ type: 'resize', cols: 120, rows: 40 }));
  });

  it('preserves raw PTY frames for xterm.js', () => {
    const terminal = attach();
    sockets[0].connect();
    sockets[0].deliver('hello\r\nagent');
    expect(terminal.frames().chunks).toEqual(['hello\r\nagent']);
  });

  it('sends keystrokes as data frames, and drops them while detached', () => {
    const terminal = attach();
    terminal.send('x');
    expect(sockets[0].sent).toEqual([]);
    sockets[0].connect();
    terminal.send('x');
    expect(sockets[0].sent).toContain(JSON.stringify({ type: 'data', data: 'x' }));
  });

  it('treats a clean server close (1000) as final and never reconnects', () => {
    const terminal = attach();
    sockets[0].connect();
    sockets[0].serverClose(1000);
    vi.advanceTimersByTime(30_000);
    expect(terminal.status()).toBe('disconnected');
    expect(sockets).toHaveLength(1);
  });

  it('reconnects on dirty close, advancing generation and resetting frames for replay', () => {
    const terminal = attach();
    sockets[0].connect();
    sockets[0].deliver('the old frame');
    const genBefore = terminal.frames().generation;
    sockets[0].serverClose(1006);
    expect(terminal.status()).toBe('reconnecting');
    vi.advanceTimersByTime(TERMINAL_BACKOFF_MS[0]);
    expect(sockets).toHaveLength(2);
    expect(terminal.frames().generation).toBe(genBefore + 1);
    expect(terminal.frames().chunks).toEqual([]);
  });

  it('spends its 5-attempt backoff budget and settles on lost', () => {
    const terminal = attach();
    for (const [i, wait] of TERMINAL_BACKOFF_MS.entries()) {
      sockets[i].serverClose(1006);
      vi.advanceTimersByTime(wait - 1);
      expect(sockets).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(i + 2);
    }
    sockets[sockets.length - 1].serverClose(1006);
    vi.advanceTimersByTime(10_000);
    expect(terminal.status()).toBe('lost');
    expect(sockets).toHaveLength(TERMINAL_BACKOFF_MS.length + 1);
  });

  it('re-arms a spent budget on visibilitychange and online events', () => {
    const terminal = attach();
    for (let attempt = 0; attempt <= TERMINAL_BACKOFF_MS.length; attempt++) {
      sockets[sockets.length - 1].serverClose(1006);
      vi.advanceTimersByTime(10_000);
    }
    const spent = sockets.length;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sockets.length).toBe(spent + 1);
    expect(terminal.status()).toBe('connecting');

    for (let attempt = 0; attempt <= TERMINAL_BACKOFF_MS.length; attempt++) {
      sockets[sockets.length - 1].serverClose(1006);
      vi.advanceTimersByTime(10_000);
    }
    const spentAgain = sockets.length;
    window.dispatchEvent(new Event('online'));
    expect(sockets.length).toBe(spentAgain + 1);
    expect(terminal.status()).toBe('connecting');
  });

  it('closing detaches and removes wake listeners so no further retries fire', () => {
    const terminal = attach();
    sockets[0].connect();
    terminal.close();
    expect(sockets[0].closedByClient).toBe(true);
    expect(terminal.status()).toBe('disconnected');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
  });

  it('floors resize dimensions and sends refreshed bearer tokens only while open', () => {
    const terminal = attach();
    terminal.sendToken('jwt-early');
    expect(sockets[0].sent).toEqual([]);
    sockets[0].connect();
    terminal.resize(90.7, 20.2);
    expect(sockets[0].sent.at(-1)).toBe(JSON.stringify({ type: 'resize', cols: 90, rows: 20 }));
    terminal.sendToken('');
    terminal.sendToken('jwt-fresh');
    expect(sockets[0].sent).toContain(JSON.stringify({ type: 'token', token: 'jwt-fresh' }));
    expect(sockets[0].sent.filter((frame) => JSON.parse(frame).type === 'token')).toHaveLength(1);
  });

  it('supports attachNow() on ReconnectingSocket to skip backoff waits', () => {
    const received: string[] = [];
    const rs = new ReconnectingSocket('ws://host/chat', open, document, {
      received: (data) => received.push(data),
    });
    rs.connect();
    sockets[0].serverClose(1006);
    expect(rs.status()).toBe('reconnecting');
    expect(sockets).toHaveLength(1);
    rs.attachNow();
    expect(sockets).toHaveLength(2);
    sockets[1].connect();
    sockets[1].deliver('hi');
    expect(received).toEqual(['hi']);
    rs.close();
  });
});

describe('agentTerminalSocketUrl', () => {
  it('builds the agent web TUI socket URL over ws(s) with encoded agent id', () => {
    expect(agentTerminalSocketUrl('https://workspaces.qits.example', 'a 1')).toBe(
      'wss://workspaces.qits.example/workspaces/agent/a%201/tui',
    );
    expect(agentTerminalSocketUrl('https://workspaces.qits.example/', 'agent/2')).toBe(
      'wss://workspaces.qits.example/workspaces/agent/agent%2F2/tui',
    );
    expect(agentTerminalSocketUrl('http://localhost:8080', 'a1')).toBe(
      'ws://localhost:8080/workspaces/agent/a1/tui',
    );
  });
});

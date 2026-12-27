import {
  ApplicationRef,
  createEnvironmentInjector,
  EnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { qitsOperation } from './operation';
import { qitsResource, type QitsResourceOptions } from './qits-resource';
import { QitsStaleReads } from './stale-reads';

interface Agent {
  name?: string;
}
type Answer =
  | { data: Agent; error: undefined; response: { status: number } }
  | { data: undefined; error: object; response: { status: number } };

const ok = (name: string): Answer => ({
  data: { name },
  error: undefined,
  response: { status: 200 },
});
const fail = (status: number): Answer => ({ data: undefined, error: {}, response: { status } });

const backend = vi.fn<(options: { path: { id: string } }) => Promise<Answer>>();
const getAgent = (options: { path: { id: string } }) => backend(options);
const read = qitsOperation({
  provider: 'qits-agents-service',
  operationId: 'getAgent',
  method: 'GET',
  call: getAgent,
  consumes: ['name'],
});

const stable = () => TestBed.inject(ApplicationRef).whenStable();
const stale = () => TestBed.inject(QitsStaleReads);
const make = (options?: QitsResourceOptions, id: () => string | undefined = () => 'a1') =>
  TestBed.runInInjectionContext(() =>
    qitsResource(
      read,
      () => {
        const agent = id();
        return agent ? { path: { id: agent } } : undefined;
      },
      options,
    ),
  );

describe('QitsStaleReads', () => {
  beforeEach(() => backend.mockReset());
  afterEach(() => vi.useRealTimers());

  it('lists a read whose reload failed, with why and since when, until a good one', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T10:00:00Z') });
    backend.mockResolvedValueOnce(ok('one'));
    const ref = make();
    await stable();
    expect(stale().all()).toEqual([]);
    expect(ref.readAt()).toEqual(new Date('2026-01-01T10:00:00Z'));

    vi.setSystemTime(new Date('2026-01-01T10:05:00Z'));
    backend.mockResolvedValueOnce(fail(500));
    ref.reload();
    await stable();
    expect(stale().all()).toMatchObject([
      {
        operation: { operationId: 'getAgent' },
        error: { status: 500 },
        readAt: new Date('2026-01-01T10:00:00Z'),
        reloading: false,
      },
    ]);

    backend.mockResolvedValueOnce(ok('two'));
    stale().reload();
    expect(stale().all()).toMatchObject([{ reloading: true }]);
    await stable();
    expect(stale().all()).toEqual([]);
    expect(ref.value()?.name).toBe('two');
    expect(ref.readAt()).toEqual(new Date('2026-01-01T10:05:00Z'));
  });

  it('lists a read once, however often it fails', async () => {
    backend.mockResolvedValueOnce(ok('one')).mockResolvedValue(fail(500));
    const ref = make();
    await stable();
    ref.reload();
    await stable();
    ref.reload();
    await stable();
    expect(stale().all()).toHaveLength(1);
  });

  it('leaves out a failed first read, a 404, and a read whose page says it', async () => {
    backend.mockResolvedValueOnce(fail(500));
    make();
    await stable();
    expect(stale().all()).toEqual([]);

    backend.mockResolvedValueOnce(ok('one')).mockResolvedValueOnce(fail(404));
    const gone = make();
    await stable();
    gone.reload();
    await stable();
    expect(gone.status()).toBe('error');
    expect(stale().all()).toEqual([]);

    backend.mockResolvedValueOnce(ok('one')).mockResolvedValueOnce(fail(500));
    const own = make({ showsReloadError: true });
    await stable();
    own.reload();
    await stable();
    expect(own.reloadError()).toMatchObject({ status: 500 });
    expect(stale().all()).toEqual([]);
  });

  it('leaves out a read that went idle, and one whose injector is gone', async () => {
    const id = signal<string | undefined>('a1');
    backend.mockResolvedValueOnce(ok('one')).mockResolvedValueOnce(fail(500));
    const idle = make({}, id);
    await stable();
    idle.reload();
    await stable();
    expect(stale().all()).toHaveLength(1);
    id.set(undefined);
    await stable();
    expect(stale().all()).toEqual([]);

    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    backend.mockResolvedValueOnce(ok('one')).mockResolvedValueOnce(fail(500));
    const left = make({ injector });
    await stable();
    left.reload();
    await stable();
    expect(stale().all()).toHaveLength(1);
    injector.destroy();
    expect(stale().all()).toEqual([]);
  });
});

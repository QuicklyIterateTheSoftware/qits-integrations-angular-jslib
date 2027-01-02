import { DOCUMENT, PLATFORM_ID, type EnvironmentProviders, type Provider } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  CAPTURE_TOAST_TIMEOUT_MS,
  QitsCaptureButton,
  resetAgentsVoicePopoverLoaderForTesting,
  resetRefinerWorkPopoverLoaderForTesting,
  setAgentsVoicePopoverLoaderForTesting,
  setRefinerWorkPopoverLoaderForTesting,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import { QITS_ELEMENT_SHARE, type QitsElementShareHandler } from './element-share';
import { QitsBearerFetch } from './sign-in/bearer-fetch';
import { provideQitsBearerSignIn } from './sign-in/provide-qits-bearer-sign-in';
import { QITS_SIGN_IN_FETCH, QitsTokens } from './sign-in/qits-tokens';
import {
  resetVoiceRuntimeLoaderForTesting,
  setVoiceRuntimeLoaderForTesting,
} from './voice/agent-voice.service';
import {
  formatAssignToast,
  formatReleaseToast,
  formatWorkKind,
  formatWorkStatus,
  parseLatestActiveWorker,
  parseRefinerWorkDetail,
  parseRefinerWorkList,
} from './work/refiner-work';

describe('refiner-work helpers (qits-6152)', () => {
  it('filters out issues, closed statuses, user assignees, and malformed rows', () => {
    const parsed = parseRefinerWorkList({
      entities: [
        {
          qualifiedId: 'shop-101',
          title: 'Checkout epic',
          archetype: 'EPIC',
          status: 'REFINED',
          assignee: 'refiner',
        },
        {
          qualifiedId: 'shop-102',
          title: 'Broken issue',
          archetype: 'ISSUE',
          status: 'OPEN',
          assignee: 'refiner',
        },
        {
          qualifiedId: 'shop-103',
          title: 'Dropped ticket',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'DROPPED',
          assignee: 'refiner',
        },
        {
          qualifiedId: 'shop-104',
          title: 'User held ticket',
          archetype: 'TICKET',
          status: 'REPORTED',
          assignee: 'refiner',
          assigneeType: 'USER',
        },
        {
          qualifiedId: '  ',
          title: 'Missing id',
        },
        {
          qualifiedId: 'shop-105',
          title: 'Refine cart UX',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'REPORTED',
          assignee: 'refiner',
        },
      ],
    });

    expect(parsed.map((item) => [item.qualifiedId, item.title])).toEqual([
      ['shop-101', 'Checkout epic'],
      ['shop-105', 'Refine cart UX'],
    ]);
  });

  it('formats kinds, statuses, detail fields, and release toast copy', () => {
    expect(formatWorkKind('TICKET', 'IMPROVEMENT')).toBe('Ticket · Improvement');
    expect(formatWorkKind('EPIC', null)).toBe('Epic');
    expect(formatWorkStatus('READY_FOR_DEV')).toBe('Ready for Dev');
    expect(formatWorkStatus('REPORTED')).toBe('Reported');
    expect(formatReleaseToast('qits-1234', 'READY_FOR_DEV')).toBe(
      'Released qits-1234 to Ready for Dev',
    );
    expect(formatReleaseToast('qits-1234', 'IMPLEMENTING')).toBe(
      'Unassigned Refiner from qits-1234',
    );

    const detail = parseRefinerWorkDetail({
      qualifiedId: 'qits-1234',
      title: 'Refine dock',
      archetype: 'TICKET',
      ticketType: 'IMPROVEMENT',
      status: 'REFINED',
      assignee: 'refiner',
      impetus: 'Owner request',
      description: 'Details here',
      acceptanceCriteria: ['Criterion A', '  ', 'Criterion B'],
    });
    expect(detail.acceptanceCriteria).toEqual(['Criterion A', 'Criterion B']);
    expect(detail.impetus).toBe('Owner request');
    expect(detail.description).toBe('Details here');
  });

  it('selects newest active non-ending worker and formats assign toast copy (qits-6191)', () => {
    expect(formatAssignToast('qits-6191', 'worker-46')).toBe('Assigned qits-6191 to worker-46');

    expect(
      parseLatestActiveWorker({
        enabled: true,
        workers: [
          {
            id: 'w-44',
            name: 'worker-44',
            state: 'WORKING',
            runState: 'RUNNING',
            createdAt: '2027-01-02T06:00:00Z',
          },
          {
            id: 'w-47',
            name: 'worker-47',
            state: 'ENDING',
            runState: 'RUNNING',
            createdAt: '2027-01-02T09:00:00Z',
          },
          {
            id: 'w-48',
            name: 'worker-48',
            state: 'WORKING',
            runState: 'STOPPED',
            createdAt: '2027-01-02T09:05:00Z',
          },
          {
            id: 'w-49',
            name: 'worker-49',
            state: 'STARTED',
            runState: 'QUEUED',
            startRefusal: 'No node has room',
            createdAt: '2027-01-02T09:10:00Z',
          },
          {
            id: 'w-50',
            name: 'worker-50',
            state: 'WORKING',
            runState: 'RUNNING',
            endingAt: '2027-01-02T09:12:00Z',
            createdAt: '2027-01-02T09:11:00Z',
          },
          {
            id: 'w-46',
            name: 'worker-46',
            state: 'WORKING',
            runState: 'RUNNING',
            createdAt: '2027-01-02T08:03:12Z',
          },
        ],
      }),
    ).toEqual({
      id: 'w-46',
      name: 'worker-46',
      createdAt: '2027-01-02T08:03:12Z',
    });

    // Natural numeric tie-breaker when timestamps match or are omitted.
    expect(
      parseLatestActiveWorker({
        enabled: true,
        workers: [
          { name: 'worker-9', state: 'WORKING', runState: 'RUNNING' },
          { name: 'worker-10', state: 'STARTED', runState: 'QUEUED' },
        ],
      })?.name,
    ).toBe('worker-10');

    // Returns null when no active non-ending workers exist or response is malformed.
    expect(parseLatestActiveWorker(null)).toBeNull();
    expect(parseLatestActiveWorker({ enabled: false, workers: [] })).toBeNull();
    expect(
      parseLatestActiveWorker({
        enabled: true,
        workers: [
          { name: 'worker-45', state: 'ENDED', runState: 'STOPPED' },
          { name: 'worker-46', state: 'ENDING', runState: 'RUNNING' },
          { name: '   ', state: 'WORKING', runState: 'RUNNING' },
        ],
      }),
    ).toBeNull();
  });
});

describe('QitsCaptureButton Refiner Work dock (qits-6152)', () => {
  const INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let fixture: ComponentFixture<QitsCaptureButton> | null = null;
  let fetchCalls: { url: string; init: RequestInit }[];
  let fetchHandler: (url: string, init: RequestInit) => Promise<Response>;

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  beforeEach(() => {
    fetchCalls = [];
    fetchHandler = async (url) => {
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: [
            {
              qualifiedId: 'shop-12',
              title: 'Checkout redesign',
              archetype: 'EPIC',
              status: 'REFINED',
              assignee: 'refiner',
              projectSlug: 'shop',
            },
            {
              qualifiedId: 'shop-15',
              title: 'Add coupon validation',
              archetype: 'TICKET',
              ticketType: 'IMPROVEMENT',
              status: 'REPORTED',
              assignee: 'refiner',
              projectSlug: 'shop',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12')) {
        return jsonResponse({
          qualifiedId: 'shop-12',
          title: 'Checkout redesign',
          archetype: 'EPIC',
          status: 'REFINED',
          assignee: 'refiner',
          impetus: 'Owner requested cleaner checkout flow',
          description: 'Streamline cart to payment in two steps.',
          acceptanceCriteria: ['Cart totals stay visible', 'Payment errors display inline'],
        });
      }
      if (url.endsWith('/projects/api/work/shop-15')) {
        return jsonResponse({
          qualifiedId: 'shop-15',
          title: 'Add coupon validation',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'REPORTED',
          assignee: 'refiner',
          impetus: null,
          description: 'Validate coupon codes before checkout.',
          acceptanceCriteria: [],
        });
      }
      if (url.includes('/workspaces/api/agents')) {
        return jsonResponse({ agents: [] });
      }
      return jsonResponse({}, 404);
    };
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = null;
    resetRefinerWorkPopoverLoaderForTesting();
    resetAgentsVoicePopoverLoaderForTesting();
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
    resetCaptureForTesting();
  });

  function mount(options: {
    pageHref?: string;
    ingestUrl?: string | null;
    resourceAttributes?: Record<string, string>;
    withBearer?: boolean;
    toastTimeoutMs?: number;
    elementShare?: QitsElementShareHandler;
  }): ComponentFixture<QitsCaptureButton> {
    const pageHref = options.pageHref ?? 'https://app.shop.example.org/orders';
    const parsedPage = new URL(pageHref);
    setCaptureRelay(
      options.ingestUrl === null
        ? null
        : {
            ingestUrl: options.ingestUrl ?? INGEST,
            resourceAttributes: options.resourceAttributes ?? {},
          },
    );
    const docProxy = new Proxy(document, {
      get(target, prop, receiver) {
        if (prop === 'location') {
          return {
            href: pageHref,
            hostname: parsedPage.hostname,
            pathname: parsedPage.pathname,
            search: parsedPage.search,
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const providers: (Provider | EnvironmentProviders)[] = [
      { provide: PLATFORM_ID, useValue: 'browser' },
      { provide: DOCUMENT, useValue: docProxy },
    ];
    if (options.toastTimeoutMs !== undefined) {
      providers.push({ provide: CAPTURE_TOAST_TIMEOUT_MS, useValue: options.toastTimeoutMs });
    }
    if (options.elementShare) {
      providers.push({ provide: QITS_ELEMENT_SHARE, useValue: options.elementShare });
    }

    if (options.withBearer !== false) {
      providers.push(
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          idpOrigin: 'https://idp.qits.example.org',
          callbackRoute: false,
        }),
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-work', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async (url: string, init: RequestInit = {}) => {
            fetchCalls.push({ url, init });
            return fetchHandler(url, init);
          },
        },
      );
    }

    TestBed.configureTestingModule({ providers });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
    return fixture;
  }

  function rootEl(): HTMLElement {
    return fixture!.nativeElement as HTMLElement;
  }

  async function openWorkPopover(): Promise<void> {
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-button')!.click();
    fixture!.detectChanges();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(
        rootEl().querySelector('.qits-work-list, .qits-work-empty, .qits-work-error'),
      ).not.toBeNull();
    });
  }

  it('hides the Work button without bearer auth or on untrusted/public/nodes/apex/foreign origins', () => {
    mount({ withBearer: false });
    expect(rootEl().querySelector('button.qits-work-button')).toBeNull();

    for (const badPage of [
      'https://public.example.org/',
      'https://public.qits.example.org/',
      'https://web1.nodes.example.org/',
      'https://node.example.org/',
      'https://example.org/',
      'https://evil.test/',
    ]) {
      fixture?.destroy();
      TestBed.resetTestingModule();
      mount({ pageHref: badPage });
      expect(rootEl().querySelector('button.qits-work-button'), badPage).toBeNull();
    }
  });

  it('places Work button right of Agents icon, lazy-loads once, lists current-project refiner items on sibling subdomains, and opens strictly read-only dialog', async () => {
    const workLoader = vi.fn(() => import('./work/refiner-work-popover.component'));
    setRefinerWorkPopoverLoaderForTesting(workLoader);

    mount({ pageHref: 'https://app.shop.example.org/orders' });

    const topRow = rootEl().querySelector('.qits-dock-top-row')!;
    expect(topRow).not.toBeNull();
    const topRowButtons = Array.from(
      topRow.querySelectorAll<HTMLButtonElement>(
        'button.qits-agents-button, button.qits-work-button',
      ),
    );
    expect(topRowButtons.map((b) => b.className)).toEqual([
      'qits-agents-button',
      'qits-work-button',
    ]);

    const workBtn = topRowButtons[1];
    expect(workBtn.classList.contains('qits-capture-button')).toBe(false);
    expect(rootEl().querySelectorAll('button.qits-capture-button')).toHaveLength(1);
    expect(workBtn.getAttribute('aria-expanded')).toBe('false');
    expect(workLoader).not.toHaveBeenCalled();

    // First click loads the lazy chunk once and queries sibling projectsOrigin for slug 'shop'.
    workBtn.click();
    fixture!.detectChanges();
    expect(workBtn.getAttribute('aria-expanded')).toBe('true');
    expect(workLoader).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelectorAll('button.qits-work-item')).toHaveLength(2);
    });

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe(
      'https://projects.qits.example.org/projects/api/projects/shop/work?assignee=refiner&active=true',
    );
    expect(fetchCalls[0].init.credentials).toBe('omit');
    expect(new Headers(fetchCalls[0].init.headers).get('authorization')).toBe('Bearer tok-work');

    const items = rootEl().querySelectorAll<HTMLButtonElement>('button.qits-work-item');
    expect(items[0].querySelector('.qits-work-item-id')?.textContent?.trim()).toBe('shop-12');
    expect(items[0].querySelector('.qits-work-item-title')?.textContent?.trim()).toBe(
      'Checkout redesign',
    );
    expect(items[1].querySelector('.qits-work-item-id')?.textContent?.trim()).toBe('shop-15');
    expect(items[1].querySelector('.qits-work-item-title')?.textContent?.trim()).toBe(
      'Add coupon validation',
    );

    // Click first item -> opens strictly read-only dialog and loads full item details.
    items[0].click();
    fixture!.detectChanges();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
    });

    expect(fetchCalls[1].url).toBe('https://projects.qits.example.org/projects/api/work/shop-12');
    expect(fetchCalls[1].init.credentials).toBe('omit');
    expect(new Headers(fetchCalls[1].init.headers).get('authorization')).toBe('Bearer tok-work');

    const dialog = rootEl().querySelector<HTMLElement>('.qits-work-dialog-backdrop')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.hasAttribute('data-qits-pick-overlay')).toBe(true);

    // Metadata, title, impetus, description, acceptance criteria rendered read-only.
    expect(dialog.querySelector('.qits-work-meta-id')?.textContent?.trim()).toBe('shop-12');
    expect(dialog.querySelector('.qits-work-meta-kind')?.textContent?.trim()).toBe('Epic');
    expect(dialog.querySelector('.qits-work-meta-status')?.textContent?.trim()).toBe('Refined');
    expect(dialog.querySelector('.qits-work-meta-assignee')?.textContent?.trim()).toBe('refiner');
    expect(dialog.querySelector('.qits-work-dialog-title')?.textContent?.trim()).toBe(
      'Checkout redesign',
    );
    expect(dialog.querySelector('.qits-work-dialog-impetus')?.textContent?.trim()).toBe(
      'Owner requested cleaner checkout flow',
    );
    expect(dialog.querySelector('.qits-work-dialog-description')?.textContent?.trim()).toBe(
      'Streamline cart to payment in two steps.',
    );
    const criteria = Array.from(dialog.querySelectorAll('.qits-work-dialog-criteria li')).map(
      (li) => li.textContent?.trim(),
    );
    expect(criteria).toEqual(['Cart totals stay visible', 'Payment errors display inline']);

    // Strictly read-only: zero editable inputs, textareas, selects, or contenteditable elements.
    expect(dialog.querySelectorAll('input, textarea, select, [contenteditable]')).toHaveLength(0);

    // Footer contains ONLY Close and Unassign Refiner.
    const footerButtons = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('.qits-work-dialog-actions button'),
    );
    expect(footerButtons.map((b) => b.textContent?.trim())).toEqual(['Close', 'Unassign Refiner']);

    // Close dialog via Escape -> keeps Work popover open.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-work-dialog-backdrop')).toBeNull();
    expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();

    // Open second item (no impetus) -> impetus section is omitted.
    rootEl().querySelectorAll<HTMLButtonElement>('button.qits-work-item')[1].click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
    });
    expect(rootEl().querySelector('.qits-work-dialog-impetus')).toBeNull();
    expect(rootEl().querySelector('.qits-work-meta-kind')?.textContent?.trim()).toBe(
      'Ticket · Improvement',
    );

    // Close dialog via Close button, then close popover via Escape.
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-dialog-close')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-work-dialog-backdrop')).toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-work-popover')).toBeNull();
    expect(workBtn.getAttribute('aria-expanded')).toBe('false');

    // Reopen synchronously from cache with zero extra chunk loader calls.
    workBtn.click();
    fixture!.detectChanges();
    expect(workLoader).toHaveBeenCalledTimes(1);
    expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();
  });

  it('unassigns Refiner via PATCH with expectedAssignee, disables while in flight, removes item + refreshes list + shows toast on 200', async () => {
    let released = false;
    let resolvePatch!: (res: Response) => void;
    let patchBody: unknown = null;

    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/work/qits-1234') && init.method === 'PATCH') {
        expect(init.credentials).toBe('omit');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-work');
        expect(new Headers(init.headers).get('content-type')).toBe('application/json');
        patchBody = JSON.parse(String(init.body));
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        });
      }
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: released
            ? []
            : [
                {
                  qualifiedId: 'qits-1234',
                  title: 'Improve work dock',
                  archetype: 'TICKET',
                  ticketType: 'IMPROVEMENT',
                  status: 'REFINED',
                  assignee: 'refiner',
                },
              ],
        });
      }
      if (url.endsWith('/projects/api/work/qits-1234')) {
        return jsonResponse({
          qualifiedId: 'qits-1234',
          title: 'Improve work dock',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'REFINED',
          assignee: 'refiner',
          description: 'Ship the Work floaty button.',
          acceptanceCriteria: ['Opens to the right'],
        });
      }
      return jsonResponse({}, 404);
    };

    mount({ pageHref: 'https://qits.example.org/work', toastTimeoutMs: 0 });
    await openWorkPopover();

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
    });

    const unassignBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-work-dialog-unassign',
    )!;
    const closeBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-work-dialog-close')!;

    // Click twice rapidly — second click is ignored while in flight.
    unassignBtn.click();
    fixture!.detectChanges();
    expect(unassignBtn.disabled).toBe(true);
    expect(closeBtn.disabled).toBe(true);
    expect(unassignBtn.textContent?.trim()).toBe('Unassigning…');
    unassignBtn.click();

    await vi.waitFor(() => {
      expect(patchBody).not.toBeNull();
    });
    expect(patchBody).toEqual({
      assignee: null,
      expectedAssignee: 'refiner',
    });
    expect(fetchCalls.filter((c) => c.init.method === 'PATCH')).toHaveLength(1);

    // Resolve 200 OK -> dialog closes, item removed, list refreshed, toast shown.
    released = true;
    resolvePatch(
      jsonResponse({
        qualifiedId: 'qits-1234',
        status: 'READY_FOR_DEV',
        assignee: null,
      }),
    );

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-backdrop')).toBeNull();
      expect(rootEl().querySelector('.qits-work-empty')).not.toBeNull();
    });

    const toast = rootEl().querySelector('.qits-capture-toast')!;
    expect(toast).not.toBeNull();
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.classList.contains('qits-capture-filed')).toBe(true);
    expect(toast.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Released qits-1234 to Ready for Dev',
    );

    // List was refreshed from the server after unassign.
    const listFetches = fetchCalls.filter((c) =>
      c.url.includes('/projects/api/projects/qits/work?assignee=refiner&active=true'),
    );
    expect(listFetches).toHaveLength(2);

    // Dismissing the toast works cleanly.
    toast.querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
  });

  it('keeps dialog open and renders 409 Conflict refusal message in inline alert banner without closing', async () => {
    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/work/shop-12') && init.method === 'PATCH') {
        return jsonResponse(
          { message: 'Acceptance criteria are required before moving to READY_FOR_DEV.' },
          409,
        );
      }
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: [
            {
              qualifiedId: 'shop-12',
              title: 'Missing criteria epic',
              archetype: 'EPIC',
              status: 'REPORTED',
              assignee: 'refiner',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12')) {
        return jsonResponse({
          qualifiedId: 'shop-12',
          title: 'Missing criteria epic',
          archetype: 'EPIC',
          status: 'REPORTED',
          assignee: 'refiner',
          description: 'Needs AC first.',
          acceptanceCriteria: [],
        });
      }
      return jsonResponse({}, 404);
    };

    mount({ pageHref: 'https://shop.example.org/' });
    await openWorkPopover();

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
    });

    const unassignBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-work-dialog-unassign',
    )!;
    unassignBtn.click();

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-alert')).not.toBeNull();
    });

    // Dialog stays open, alert carries role="alert" with backend message, button re-enabled.
    expect(rootEl().querySelector('.qits-work-dialog-backdrop')).not.toBeNull();
    const alert = rootEl().querySelector<HTMLElement>('.qits-work-dialog-alert')!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent?.trim()).toBe(
      'Acceptance criteria are required before moving to READY_FOR_DEV.',
    );
    expect(unassignBtn.disabled).toBe(false);
    expect(unassignBtn.textContent?.trim()).toBe('Unassign Refiner');
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
  });

  it('shows loading shell and retryable error state when lazy work chunk fails to load', async () => {
    let rejectChunk!: (err: Error) => void;
    const workLoader = vi
      .fn<() => Promise<typeof import('./work/refiner-work-popover.component')>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectChunk = reject;
          }),
      )
      .mockImplementationOnce(() => import('./work/refiner-work-popover.component'));
    setRefinerWorkPopoverLoaderForTesting(workLoader);

    mount({ pageHref: 'https://shop.example.org/' });
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-button')!.click();
    fixture!.detectChanges();

    const shell = rootEl().querySelector<HTMLElement>('.qits-work-popover')!;
    expect(shell).not.toBeNull();
    expect(shell.hasAttribute('data-qits-pickable')).toBe(true);
    expect(shell.hasAttribute('data-qits-pick-overlay')).toBe(false);
    expect(shell.querySelector('.qits-work-status')?.textContent).toContain('Loading work');

    rejectChunk(new Error('Work chunk failed'));
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-error')?.textContent).toContain(
        'Work chunk failed',
      );
    });

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelectorAll('button.qits-work-item')).toHaveLength(2);
    });
    expect(workLoader).toHaveBeenCalledTimes(2);
  });

  it('shows retryable error state when list fetch fails, handles empty state, and supports mutual exclusivity & outside click', async () => {
    let listAttempt = 0;
    fetchHandler = async (url) => {
      if (url.includes('/work?assignee=refiner&active=true')) {
        listAttempt++;
        if (listAttempt === 1) {
          return new Response('server error', { status: 503 });
        }
        return jsonResponse({ entities: [] });
      }
      if (url.includes('/workspaces/api/agents')) {
        return jsonResponse({ agents: [] });
      }
      return jsonResponse({}, 404);
    };

    setAgentsVoicePopoverLoaderForTesting(() => import('./voice/agents-voice-popover.component'));
    setVoiceRuntimeLoaderForTesting(() => import('./voice/voice-runtime'));

    mount({
      pageHref: 'https://qits.example.org/',
      resourceAttributes: { 'qits.project.slug': 'billing' },
    });
    expect(TestBed.inject(QitsBearerFetch)).toBeDefined();

    // Open Work -> 503 retryable error -> Retry -> empty state.
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-button')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-error')?.textContent).toContain('HTTP 503');
    });
    expect(fetchCalls[0].url).toBe(
      'https://projects.qits.example.org/projects/api/projects/billing/work?assignee=refiner&active=true',
    );

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-empty')?.textContent).toContain(
        'No work items assigned to Refiner',
      );
    });

    // Opening Agents closes Work popover (mutual exclusivity).
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-work-popover')).toBeNull();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();

    // Opening Work closes Agents popover.
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-button')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();

    // Clicking outside closes Work popover.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-work-popover')).toBeNull();
  });

  it('discovers latest active worker, assigns directly via PATCH with mutual exclusion, updates list, and shows toast (qits-6191)', async () => {
    let assigned = false;
    let resolvePatch!: (res: Response) => void;
    let patchBody: unknown = null;

    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/workers')) {
        expect(init.credentials).toBe('omit');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-work');
        return jsonResponse({
          enabled: true,
          workers: [
            {
              id: 'w-44',
              name: 'worker-44',
              state: 'WORKING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T06:00:00Z',
            },
            {
              id: 'w-46',
              name: 'worker-46',
              state: 'WORKING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T08:03:12Z',
            },
            {
              id: 'w-47',
              name: 'worker-47',
              state: 'ENDING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T09:00:00Z',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-15') && init.method === 'PATCH') {
        expect(init.credentials).toBe('omit');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-work');
        expect(new Headers(init.headers).get('content-type')).toBe('application/json');
        patchBody = JSON.parse(String(init.body));
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        });
      }
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: assigned
            ? []
            : [
                {
                  qualifiedId: 'shop-15',
                  title: 'Add coupon validation',
                  archetype: 'TICKET',
                  ticketType: 'IMPROVEMENT',
                  status: 'REPORTED',
                  assignee: 'refiner',
                  projectSlug: 'shop',
                },
              ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-15')) {
        return jsonResponse({
          qualifiedId: 'shop-15',
          title: 'Add coupon validation',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'REPORTED',
          assignee: 'refiner',
          description: 'Validate coupon codes before checkout.',
          acceptanceCriteria: [],
        });
      }
      return jsonResponse({}, 404);
    };

    mount({ pageHref: 'https://app.shop.example.org/orders', toastTimeoutMs: 0 });
    await openWorkPopover();

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
      expect(rootEl().querySelector('button.qits-work-dialog-assign')).not.toBeNull();
    });

    const footerButtons = Array.from(
      rootEl().querySelectorAll<HTMLButtonElement>('.qits-work-dialog-actions button'),
    );
    expect(footerButtons.map((b) => b.textContent?.trim())).toEqual([
      'Close',
      'Assign to worker-46',
      'Unassign Refiner',
    ]);

    const closeBtn = footerButtons[0];
    const assignBtn = footerButtons[1];
    const unassignBtn = footerButtons[2];

    // Click Assign -> disables all three footer buttons and ignores concurrent/double clicks & Escape.
    assignBtn.click();
    fixture!.detectChanges();
    expect(assignBtn.disabled).toBe(true);
    expect(unassignBtn.disabled).toBe(true);
    expect(closeBtn.disabled).toBe(true);
    expect(assignBtn.textContent?.trim()).toBe('Assigning…');

    assignBtn.click();
    unassignBtn.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-work-dialog-backdrop')).not.toBeNull();

    await vi.waitFor(() => {
      expect(patchBody).not.toBeNull();
    });
    expect(patchBody).toEqual({
      assignee: 'worker-46',
      expectedAssignee: 'refiner',
    });
    expect(fetchCalls.filter((c) => c.init.method === 'PATCH')).toHaveLength(1);

    // Resolve 200 OK -> removes item, closes dialog, refreshes list, shows confirmation toast.
    assigned = true;
    resolvePatch(
      jsonResponse({
        qualifiedId: 'shop-15',
        status: 'REPORTED',
        assignee: 'worker-46',
      }),
    );

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-backdrop')).toBeNull();
      expect(rootEl().querySelector('.qits-work-empty')).not.toBeNull();
    });

    const toast = rootEl().querySelector('.qits-capture-toast')!;
    expect(toast).not.toBeNull();
    expect(toast.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Assigned shop-15 to worker-46',
    );
  });

  it('keeps dialog open and shows alert on 409 conflict or network error during direct worker assign (qits-6191)', async () => {
    let attempt = 0;
    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/workers')) {
        return jsonResponse({
          enabled: true,
          workers: [
            {
              id: 'w-46',
              name: 'worker-46',
              state: 'WORKING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T08:03:12Z',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12') && init.method === 'PATCH') {
        attempt++;
        if (attempt === 1) {
          return jsonResponse({ message: 'Item is no longer assigned to refiner.' }, 409);
        }
        throw new Error('Network unreachable');
      }
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: [
            {
              qualifiedId: 'shop-12',
              title: 'Checkout redesign',
              archetype: 'EPIC',
              status: 'REPORTED',
              assignee: 'refiner',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12')) {
        return jsonResponse({
          qualifiedId: 'shop-12',
          title: 'Checkout redesign',
          archetype: 'EPIC',
          status: 'REPORTED',
          assignee: 'refiner',
          description: 'Needs worker review.',
          acceptanceCriteria: [],
        });
      }
      return jsonResponse({}, 404);
    };

    mount({ pageHref: 'https://shop.example.org/' });
    await openWorkPopover();

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-work-dialog-assign')).not.toBeNull();
    });

    const assignBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-work-dialog-assign')!;
    assignBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-alert')?.textContent?.trim()).toBe(
        'Item is no longer assigned to refiner.',
      );
    });
    expect(rootEl().querySelector('.qits-work-dialog-backdrop')).not.toBeNull();
    expect(assignBtn.disabled).toBe(false);
    expect(assignBtn.textContent?.trim()).toBe('Assign to worker-46');
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    // Network error also stays open and updates inline alert banner.
    assignBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-alert')?.textContent?.trim()).toBe(
        'Network unreachable',
      );
    });
    expect(rootEl().querySelector('.qits-work-dialog-backdrop')).not.toBeNull();
    expect(assignBtn.disabled).toBe(false);
  });

  it('hides direct-assign button cleanly without errors when no active worker runs or worker lookup fails (qits-6191)', async () => {
    let workersFail = false;
    fetchHandler = async (url) => {
      if (url.endsWith('/projects/api/workers')) {
        if (workersFail) {
          throw new Error('workers endpoint down');
        }
        return jsonResponse({
          enabled: true,
          workers: [
            {
              id: 'w-45',
              name: 'worker-45',
              state: 'ENDING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T07:00:00Z',
            },
            {
              id: 'w-46',
              name: 'worker-46',
              state: 'WORKING',
              runState: 'STOPPED',
              createdAt: '2027-01-02T08:00:00Z',
            },
          ],
        });
      }
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: [
            {
              qualifiedId: 'shop-12',
              title: 'Checkout redesign',
              archetype: 'EPIC',
              status: 'REPORTED',
              assignee: 'refiner',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12')) {
        return jsonResponse({
          qualifiedId: 'shop-12',
          title: 'Checkout redesign',
          archetype: 'EPIC',
          status: 'REPORTED',
          assignee: 'refiner',
          description: 'Ready for review.',
          acceptanceCriteria: [],
        });
      }
      return jsonResponse({}, 404);
    };

    mount({ pageHref: 'https://shop.example.org/' });
    await openWorkPopover();

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
      expect(fetchCalls.some((c) => c.url.endsWith('/projects/api/workers'))).toBe(true);
    });
    fixture!.detectChanges();

    expect(rootEl().querySelector('button.qits-work-dialog-assign')).toBeNull();
    expect(rootEl().querySelector('.qits-work-dialog-alert')).toBeNull();
    expect(
      Array.from(rootEl().querySelectorAll('.qits-work-dialog-actions button')).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['Close', 'Unassign Refiner']);

    // Close and reopen while worker lookup throws -> still hidden cleanly without errors.
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-dialog-close')!.click();
    fixture!.detectChanges();
    workersFail = true;
    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-description')).not.toBeNull();
      expect(fetchCalls.filter((c) => c.url.endsWith('/projects/api/workers'))).toHaveLength(2);
    });
    fixture!.detectChanges();

    expect(rootEl().querySelector('button.qits-work-dialog-assign')).toBeNull();
    expect(rootEl().querySelector('.qits-work-dialog-alert')).toBeNull();
  });

  it('disables Assign to latest worker while Unassign Refiner is in flight (qits-6191)', async () => {
    let resolvePatch!: (res: Response) => void;
    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/workers')) {
        return jsonResponse({
          enabled: true,
          workers: [
            {
              id: 'w-46',
              name: 'worker-46',
              state: 'WORKING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T08:03:12Z',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12') && init.method === 'PATCH') {
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        });
      }
      if (url.includes('/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: [
            {
              qualifiedId: 'shop-12',
              title: 'Checkout redesign',
              archetype: 'EPIC',
              status: 'REFINED',
              assignee: 'refiner',
            },
          ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-12')) {
        return jsonResponse({
          qualifiedId: 'shop-12',
          title: 'Checkout redesign',
          archetype: 'EPIC',
          status: 'REFINED',
          assignee: 'refiner',
          description: 'Desc',
          acceptanceCriteria: ['AC 1'],
        });
      }
      return jsonResponse({}, 404);
    };

    mount({ pageHref: 'https://shop.example.org/', toastTimeoutMs: 0 });
    await openWorkPopover();

    rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-work-dialog-assign')).not.toBeNull();
    });

    const assignBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-work-dialog-assign')!;
    const unassignBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-work-dialog-unassign',
    )!;
    unassignBtn.click();
    fixture!.detectChanges();

    expect(unassignBtn.disabled).toBe(true);
    expect(assignBtn.disabled).toBe(true);
    assignBtn.click();
    await vi.waitFor(() => {
      expect(fetchCalls.filter((c) => c.init.method === 'PATCH')).toHaveLength(1);
    });
    expect(
      JSON.parse(String(fetchCalls.find((c) => c.init.method === 'PATCH')!.init.body)),
    ).toEqual({
      assignee: null,
      expectedAssignee: 'refiner',
    });

    resolvePatch(jsonResponse({ qualifiedId: 'shop-12', status: 'READY_FOR_DEV', assignee: null }));
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-dialog-backdrop')).toBeNull();
    });
  });

  it('keeps Work popover open on picker/camera start, picks a Work row without opening its dialog, and leaves Work dialog unpickable (qits-6202)', async () => {
    const originalDecode = HTMLImageElement.prototype.decode;
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;

    HTMLImageElement.prototype.decode = vi.fn().mockResolvedValue(undefined);
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      scale: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '',
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi
      .fn()
      .mockReturnValue('data:image/png;base64,iVBORw0KGgo=');
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-work-preview');
    URL.revokeObjectURL = vi.fn();

    const elementShare: QitsElementShareHandler = {
      listTargets: async () => [{ id: 'agent-1', label: 'Alpha Agent' }],
      preferredTargetId: () => 'agent-1',
      send: async () => ({ summary: 'Sent' }),
    };

    try {
      mount({ pageHref: 'https://app.shop.example.org/orders', elementShare });
      await openWorkPopover();

      const popover = rootEl().querySelector<HTMLElement>('.qits-work-popover')!;
      expect(popover.hasAttribute('data-qits-pickable')).toBe(true);
      expect(popover.hasAttribute('data-qits-pick-overlay')).toBe(false);

      // Starting element picker leaves Work popover open.
      const shareBtn = rootEl().querySelector<HTMLButtonElement>(
        'button.qits-element-share-button',
      )!;
      shareBtn.click();
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();
      expect(shareBtn.classList.contains('qits-capture-picking')).toBe(true);

      // Picking a Work item resolves to element-share preview without opening .qits-work-dialog-backdrop.
      const workItem = rootEl().querySelector<HTMLButtonElement>('button.qits-work-item')!;
      workItem.getBoundingClientRect = () =>
        ({
          left: 120,
          top: 120,
          right: 360,
          bottom: 164,
          width: 240,
          height: 44,
          x: 120,
          y: 120,
          toJSON: () => ({}),
        }) as DOMRect;
      workItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

      await vi.waitFor(() => {
        fixture!.detectChanges();
        expect(rootEl().querySelector('.qits-element-share-dialog')).not.toBeNull();
      });
      expect(rootEl().querySelector('.qits-work-dialog-backdrop')).toBeNull();
      expect(fetchCalls.filter((c) => c.url.endsWith('/projects/api/work/shop-12'))).toHaveLength(
        0,
      );

      rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();

      // Camera capture keeps Work popover open; Escape cancels only picker and leaves Work popover open.
      const cameraBtn = rootEl().querySelector<HTMLButtonElement>(
        'button.qits-capture-button:not(.qits-element-share-button)',
      )!;
      cameraBtn.click();
      fixture!.detectChanges();
      expect(cameraBtn.classList.contains('qits-capture-picking')).toBe(true);
      expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      await vi.waitFor(() => {
        fixture!.detectChanges();
        expect(cameraBtn.classList.contains('qits-capture-picking')).toBe(false);
      });
      expect(rootEl().querySelector('.qits-work-popover')).not.toBeNull();

      // Without a running picker, clicking outside still closes Work popover.
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-work-popover')).toBeNull();
    } finally {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      if (originalDecode) {
        HTMLImageElement.prototype.decode = originalDecode;
      } else {
        delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
      }
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });
});

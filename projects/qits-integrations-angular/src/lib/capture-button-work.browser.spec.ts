import {
  ApplicationRef,
  Component,
  createComponent,
  EnvironmentInjector,
  type ComponentRef,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import {
  CAPTURE_TOAST_TIMEOUT_MS,
  QitsCaptureButton,
  resetAgentsVoicePopoverLoaderForTesting,
  resetRefinerWorkPopoverLoaderForTesting,
  setAgentsVoicePopoverLoaderForTesting,
  setRefinerWorkPopoverLoaderForTesting,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import { provideQitsBearerSignIn } from './sign-in/provide-qits-bearer-sign-in';
import { QITS_SIGN_IN_FETCH, QitsTokens } from './sign-in/qits-tokens';
import {
  resetVoiceRuntimeLoaderForTesting,
  setVoiceRuntimeLoaderForTesting,
} from './voice/agent-voice.service';

@Component({
  selector: 'qits-work-browser-shell',
  imports: [RouterOutlet],
  template: '<main id="work-browser-shell"><router-outlet /></main>',
})
class WorkBrowserShell {}

@Component({
  selector: 'qits-work-browser-home',
  template: '<section id="work-home">Home</section>',
})
class WorkBrowserHome {}

describe('QitsCaptureButton Refiner Work dock in Chromium (qits-6152)', () => {
  const INGEST_URL = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let dockRef: ComponentRef<QitsCaptureButton> | null = null;
  let fetchHandler: (url: string, init: RequestInit) => Promise<Response>;
  let fetchCalls: { url: string; init: RequestInit }[];

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  beforeEach(() => {
    fetchCalls = [];
    setCaptureRelay({
      ingestUrl: INGEST_URL,
      resourceAttributes: { 'qits.project.slug': 'shop' },
    });
    fetchHandler = async () => jsonResponse({ entities: [] });

    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '', component: WorkBrowserHome }]),
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          platformDomain: 'qits.example.org',
          callbackRoute: false,
        }),
        { provide: CAPTURE_TOAST_TIMEOUT_MS, useValue: 0 },
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-browser-work', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async (url: string, init: RequestInit = {}) => {
            fetchCalls.push({ url, init });
            return fetchHandler(url, init);
          },
        },
      ],
    });
  });

  afterEach(() => {
    if (dockRef) {
      dockRef.location.nativeElement.remove();
      dockRef.destroy();
      dockRef = null;
    }
    resetRefinerWorkPopoverLoaderForTesting();
    resetAgentsVoicePopoverLoaderForTesting();
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
    resetCaptureForTesting();
  });

  function mountDock(): HTMLElement {
    const appRef = TestBed.inject(ApplicationRef);
    dockRef = createComponent(QitsCaptureButton, {
      environmentInjector: TestBed.inject(EnvironmentInjector),
    });
    appRef.attachView(dockRef.hostView);
    document.body.appendChild(dockRef.location.nativeElement);
    dockRef.changeDetectorRef.detectChanges();
    return dockRef.location.nativeElement as HTMLElement;
  }

  it('places Work button right of Agents, opens menu to the right, opens read-only dialog, handles 409 alert then 200 release + toast, and enforces mutual exclusivity and Escape', async () => {
    let patchAttempts = 0;
    let released = false;

    fetchHandler = async (url, init) => {
      if (url.includes('/projects/api/projects/shop/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: released
            ? []
            : [
                {
                  qualifiedId: 'shop-42',
                  title: 'Refine checkout summary',
                  archetype: 'TICKET',
                  ticketType: 'IMPROVEMENT',
                  status: 'REFINED',
                  assignee: 'refiner',
                  projectSlug: 'shop',
                },
              ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-42') && init.method === 'PATCH') {
        patchAttempts++;
        if (patchAttempts === 1) {
          return jsonResponse({ message: 'Acceptance criteria are required.' }, 409);
        }
        released = true;
        return jsonResponse({
          qualifiedId: 'shop-42',
          status: 'READY_FOR_DEV',
          assignee: null,
        });
      }
      if (url.endsWith('/projects/api/work/shop-42')) {
        return jsonResponse({
          qualifiedId: 'shop-42',
          title: 'Refine checkout summary',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'REFINED',
          assignee: 'refiner',
          impetus: 'Owner review 2027-01-01',
          description: 'Show itemized taxes and shipping before submit.',
          acceptanceCriteria: ['Tax line shown', 'Shipping line shown'],
        });
      }
      if (url.includes('/workspaces/api/agents')) {
        return jsonResponse({ agents: [] });
      }
      return jsonResponse({}, 404);
    };

    const workLoader = vi.fn(() => import('./work/refiner-work-popover.component'));
    setRefinerWorkPopoverLoaderForTesting(workLoader);
    setAgentsVoicePopoverLoaderForTesting(() => import('./voice/agents-voice-popover.component'));
    setVoiceRuntimeLoaderForTesting(() => import('./voice/voice-runtime'));

    const shellFixture = TestBed.createComponent(WorkBrowserShell);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/');
    shellFixture.detectChanges();
    const urlBefore = router.url;

    const dockEl = mountDock();
    const agentsBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!;
    const workBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-work-button')!;
    const cameraBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-capture-button')!;
    expect(agentsBtn).not.toBeNull();
    expect(workBtn).not.toBeNull();
    expect(workLoader).not.toHaveBeenCalled();

    // Geometry: Work button is 44x44 immediately right of Agents button, aligned horizontally, above camera row.
    const agentsRect = agentsBtn.getBoundingClientRect();
    const workRect = workBtn.getBoundingClientRect();
    const cameraRect = cameraBtn.getBoundingClientRect();
    expect(Math.round(workRect.width)).toBe(44);
    expect(Math.round(workRect.height)).toBe(44);
    expect(workRect.left).toBeGreaterThanOrEqual(agentsRect.right);
    expect(Math.abs(workRect.top - agentsRect.top)).toBeLessThan(2);
    expect(workRect.bottom).toBeLessThanOrEqual(cameraRect.top);

    // Click Work button -> lazy-loads popover opening to the right of the Work button.
    workBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(workLoader).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-work-item')).not.toBeNull();
    });

    const popover = dockEl.querySelector<HTMLElement>('.qits-work-popover')!;
    expect(popover.hasAttribute('data-qits-pick-overlay')).toBe(true);
    if (window.innerWidth >= 420) {
      const popoverRect = popover.getBoundingClientRect();
      expect(popoverRect.left).toBeGreaterThanOrEqual(workRect.right);
    }

    // Click item -> opens strictly read-only dialog.
    dockEl.querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-work-dialog-description')).not.toBeNull();
    });

    const dialog = dockEl.querySelector<HTMLElement>('.qits-work-dialog-backdrop')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.hasAttribute('data-qits-pick-overlay')).toBe(true);
    expect(dialog.querySelectorAll('input, textarea, select, [contenteditable]')).toHaveLength(0);
    expect(
      Array.from(dialog.querySelectorAll('.qits-work-dialog-actions button')).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['Close', 'Unassign Refiner']);

    // First Unassign returns 409 -> renders inline role="alert" without closing.
    const unassignBtn = dialog.querySelector<HTMLButtonElement>(
      'button.qits-work-dialog-unassign',
    )!;
    unassignBtn.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-work-dialog-alert')).not.toBeNull();
    });
    expect(dockEl.querySelector('.qits-work-dialog-alert')?.textContent?.trim()).toBe(
      'Acceptance criteria are required.',
    );
    expect(dockEl.querySelector('.qits-work-dialog-backdrop')).not.toBeNull();

    // Second Unassign returns 200 -> closes dialog, empties list, shows toast without navigating.
    unassignBtn.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-work-dialog-backdrop')).toBeNull();
      expect(dockEl.querySelector('.qits-work-empty')).not.toBeNull();
    });
    expect(router.url).toBe(urlBefore);
    expect(dockEl.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Released shop-42 to Ready for Dev',
    );
    expect(
      fetchCalls.some(
        (c) =>
          c.url === 'https://projects.qits.example.org/projects/api/work/shop-42' &&
          c.init.method === 'PATCH',
      ),
    ).toBe(true);

    // Mutual exclusivity: opening Agents closes Work; opening Work closes Agents.
    agentsBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-work-popover')).toBeNull();
    expect(dockEl.querySelector('.qits-agents-popover')).not.toBeNull();

    workBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-agents-popover')).toBeNull();
    expect(dockEl.querySelector('.qits-work-popover')).not.toBeNull();
    expect(workLoader).toHaveBeenCalledTimes(1);

    // Escape closes Work popover; outside click closes reopened Work popover.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-work-popover')).toBeNull();

    workBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-work-popover')).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-work-popover')).toBeNull();
  });

  it('renders Assign to <latest worker> next to Unassign Refiner in Chromium, handles 409 alert then 200 direct assign + toast (qits-6191)', async () => {
    let patchAttempts = 0;
    let assigned = false;
    let lastPatchBody: unknown = null;

    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/workers')) {
        return jsonResponse({
          enabled: true,
          workers: [
            {
              id: 'w-45',
              name: 'worker-45',
              state: 'WORKING',
              runState: 'RUNNING',
              createdAt: '2027-01-02T07:00:00Z',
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
      if (url.includes('/projects/api/projects/shop/work?assignee=refiner&active=true')) {
        return jsonResponse({
          entities: assigned
            ? []
            : [
                {
                  qualifiedId: 'shop-42',
                  title: 'Refine checkout summary',
                  archetype: 'TICKET',
                  ticketType: 'IMPROVEMENT',
                  status: 'REPORTED',
                  assignee: 'refiner',
                  projectSlug: 'shop',
                },
              ],
        });
      }
      if (url.endsWith('/projects/api/work/shop-42') && init.method === 'PATCH') {
        lastPatchBody = JSON.parse(String(init.body));
        patchAttempts++;
        if (patchAttempts === 1) {
          return jsonResponse({ message: 'Assignee changed concurrently.' }, 409);
        }
        assigned = true;
        return jsonResponse({
          qualifiedId: 'shop-42',
          status: 'REPORTED',
          assignee: 'worker-46',
        });
      }
      if (url.endsWith('/projects/api/work/shop-42')) {
        return jsonResponse({
          qualifiedId: 'shop-42',
          title: 'Refine checkout summary',
          archetype: 'TICKET',
          ticketType: 'IMPROVEMENT',
          status: 'REPORTED',
          assignee: 'refiner',
          description: 'Clear enough for worker implementation.',
          acceptanceCriteria: [],
        });
      }
      return jsonResponse({}, 404);
    };

    setRefinerWorkPopoverLoaderForTesting(() => import('./work/refiner-work-popover.component'));

    const shellFixture = TestBed.createComponent(WorkBrowserShell);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/');
    shellFixture.detectChanges();
    const urlBefore = router.url;

    const dockEl = mountDock();
    dockEl.querySelector<HTMLButtonElement>('button.qits-work-button')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-work-item')).not.toBeNull();
    });

    dockEl.querySelector<HTMLButtonElement>('button.qits-work-item')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-work-dialog-description')).not.toBeNull();
      expect(dockEl.querySelector('button.qits-work-dialog-assign')).not.toBeNull();
    });

    const dialog = dockEl.querySelector<HTMLElement>('.qits-work-dialog-backdrop')!;
    expect(dialog.querySelectorAll('input, textarea, select, [contenteditable]')).toHaveLength(0);
    const footerButtons = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('.qits-work-dialog-actions button'),
    );
    expect(footerButtons.map((b) => b.textContent?.trim())).toEqual([
      'Close',
      'Assign to worker-46',
      'Unassign Refiner',
    ]);

    const assignBtn = footerButtons[1];
    const unassignBtn = footerButtons[2];
    expect(assignBtn.nextElementSibling).toBe(unassignBtn);
    const assignRect = assignBtn.getBoundingClientRect();
    const unassignRect = unassignBtn.getBoundingClientRect();
    expect(assignRect.width).toBeGreaterThan(0);
    expect(unassignRect.width).toBeGreaterThan(0);
    if (Math.abs(assignRect.top - unassignRect.top) < 2) {
      expect(assignRect.right).toBeLessThanOrEqual(unassignRect.left + 1);
    }

    // 409 Conflict keeps dialog open and shows inline role="alert".
    assignBtn.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-work-dialog-alert')?.textContent?.trim()).toBe(
        'Assignee changed concurrently.',
      );
    });
    expect(dockEl.querySelector('.qits-work-dialog-backdrop')).not.toBeNull();

    // 200 OK patches assignee to worker-46, closes dialog, removes item, shows toast, no navigation.
    assignBtn.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-work-dialog-backdrop')).toBeNull();
      expect(dockEl.querySelector('.qits-work-empty')).not.toBeNull();
    });
    expect(lastPatchBody).toEqual({
      assignee: 'worker-46',
      expectedAssignee: 'refiner',
    });
    expect(router.url).toBe(urlBefore);
    expect(dockEl.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Assigned shop-42 to worker-46',
    );
  });
});

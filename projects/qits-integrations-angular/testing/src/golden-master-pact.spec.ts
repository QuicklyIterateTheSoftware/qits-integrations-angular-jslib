/// <reference types="node" />
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MatchersV3, PactV4 } from '@pact-foundation/pact';
import {
  addGoldenInteraction,
  assertPactFile,
  exampleBody,
  exampleHeaders,
  examplePath,
  exampleQuery,
  type GoldenMasters,
  goldenMasters,
  type GoldenOperation,
  type ListLength,
  useRouteLookup,
} from './golden-master-pact';

const PACKAGE = '@qits/demo-golden-masters';
/** The smallest PNG: one transparent pixel. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const ID = '00000000-0000-4000-8000-000000000001';
/** Path params holding reserved characters (ticket qits-2409), as a provider's state names them. */
const NAMED = {
  maven: 'eu.wohlben.qits:contract-maven',
  npm: '@contract/contract-scoped',
  file: 'src/app/projects/[slug]/page.html',
  version: '2100.1.0',
} as const;
const PROJECT_ID = '00000000-0000-4000-8000-000000000002';
/** A state's own caller (ticket qits-2805), as a provider's state hands it out. */
const BEARER = 'Bearer contract-0001';
/** A recorded text body (ticket qits-2058): it looks like JSON in no place, and ends in a newline. */
const THING_PAGE = '<!doctype html>\n<h1>Thing “a”</h1>\n';

/** A throwaway project holding a golden-master package in its node_modules. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'qits-golden-'));
  const tree = join(root, 'node_modules', PACKAGE, 'golden-masters');
  mkdirSync(tree, { recursive: true });
  const index = {
    formatVersion: 1,
    provider: 'qits-demo',
    states: [
      {
        name: 'a thing exists',
        params: { thingId: ID },
        operations: [
          {
            operationId: 'getThing',
            method: 'GET',
            path: '/things/{thingId}',
            status: 200,
            file: 'get-thing.json',
            frozen: { ids: ['$.id'], instants: ['$.created'] },
          },
          {
            operationId: 'listThings',
            method: 'GET',
            path: '/things',
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listRecent',
            method: 'GET',
            path: '/things',
            query: { limit: '20' },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'finishThing',
            method: 'POST',
            path: '/things/{thingId}/transition',
            body: { target: 'DONE' },
            status: 200,
            file: 'get-thing.json',
            frozen: { ids: ['$.id'], instants: ['$.created'] },
          },
          {
            operationId: 'listMixed',
            method: 'GET',
            path: '/mixed',
            status: 200,
            file: 'list-mixed.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listTransitions',
            method: 'GET',
            path: '/transitions',
            status: 200,
            file: 'list-transitions.json',
          },
          {
            operationId: 'listCriteria',
            method: 'GET',
            path: '/criteria',
            status: 200,
            file: 'list-criteria.json',
            frozen: { ids: ['$.criteria[*].predicate.entityId'] },
          },
          {
            operationId: 'getPicture',
            method: 'GET',
            path: '/things/{thingId}/picture',
            status: 200,
            responseHeaders: { 'Content-Type': 'image/png' },
            file: null,
          },
          {
            operationId: 'getThingPage',
            method: 'GET',
            path: '/things/{thingId}/page',
            status: 200,
            responseHeaders: { 'Content-Type': 'text/html' },
            file: 'get-thing-page.html',
          },
          {
            operationId: 'listSizes',
            method: 'GET',
            path: '/sizes',
            status: 200,
            file: 'list-sizes.json',
            frozen: { ids: ['$.entries[*].id'] },
          },
          {
            operationId: 'getNumbers',
            method: 'GET',
            path: '/numbers',
            status: 200,
            file: 'get-numbers.json',
            frozen: {},
          },
          {
            operationId: 'getToggle',
            method: 'GET',
            path: '/toggles/{thingId}',
            status: 200,
            file: 'get-toggle.json',
            frozen: {},
          },
        ],
      },
      {
        name: 'named things exist',
        params: NAMED,
        operations: [
          {
            operationId: 'getMavenSbom',
            method: 'GET',
            path: '/sboms/maven/{maven}/-/{version}',
            status: 200,
            file: 'get-thing.json',
          },
          {
            operationId: 'getNpmSbom',
            method: 'GET',
            path: '/sboms/npm/{npm}/-/{version}',
            status: 200,
            file: 'get-thing.json',
          },
          {
            operationId: 'getFile',
            method: 'GET',
            path: '/files/v{version}/{file}',
            status: 200,
            file: 'get-thing.json',
          },
          {
            operationId: 'findSboms',
            method: 'GET',
            path: '/sboms',
            query: { coordinate: '{maven}' },
            status: 200,
            file: 'get-thing.json',
          },
        ],
      },
      {
        name: 'a caller signed in',
        params: { authorization: BEARER, tenant: 'qits' },
        operations: [
          {
            operationId: 'getMine',
            method: 'GET',
            path: '/mine',
            headers: {
              Authorization: '{authorization}',
              'X-Tenant': 'tenant {tenant}',
              'X-Plain': 'yes',
            },
            status: 200,
            file: 'get-thing.json',
            frozen: { ids: ['$.id'] },
          },
          {
            operationId: 'getOther',
            method: 'GET',
            path: '/other',
            headers: { Authorization: '{missing}' },
            status: 200,
            file: 'get-thing.json',
          },
        ],
      },
      {
        name: 'a project exists',
        params: { projectId: PROJECT_ID },
        operations: [
          {
            operationId: 'listProjectThings',
            method: 'GET',
            path: '/things',
            query: { project: '{projectId}', limit: '20' },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listUnknownProjectThings',
            method: 'GET',
            path: '/things',
            query: { project: '{missingId}' },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
        ],
      },
      {
        name: 'two projects exist',
        params: { projectSlug: 'alpha', secondProjectSlug: 'beta.two' },
        operations: [
          {
            operationId: 'listByLiteralTags',
            method: 'GET',
            path: '/things',
            query: { tag: ['one', 'two'], active: 'true' },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listSingleProjectList',
            method: 'GET',
            path: '/things',
            query: {
              order: 'tree',
              project: ['{secondProjectSlug}'],
            },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listTwoProjects',
            method: 'GET',
            path: '/things',
            query: {
              order: 'tree',
              active: 'true',
              project: ['{projectSlug}', '{secondProjectSlug}'],
            },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listMixedProjects',
            method: 'GET',
            path: '/things',
            query: {
              project: ['pinned', '{projectSlug}', 'extra-{secondProjectSlug}'],
            },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
          {
            operationId: 'listMissingInList',
            method: 'GET',
            path: '/things',
            query: {
              project: ['{projectSlug}', '{missingSlug}'],
            },
            status: 200,
            file: 'list-things.json',
            frozen: { ids: ['$.entries[*].id'], listFilteredTo: '$.entries' },
          },
        ],
      },
    ],
  };
  writeFileSync(join(tree, 'index.json'), JSON.stringify(index));
  writeFileSync(
    join(tree, 'get-thing.json'),
    JSON.stringify({ id: ID, name: 'a', created: '2026-01-01T00:00:00Z', backup: null }),
  );
  writeFileSync(join(tree, 'get-thing-page.html'), THING_PAGE);
  writeFileSync(join(tree, 'list-things.json'), JSON.stringify({ entries: [{ id: ID, size: 3 }] }));
  writeFileSync(
    join(tree, 'list-mixed.json'),
    JSON.stringify({
      entries: [
        { id: ID, parts: [{ size: 1 }, { size: 2 }] },
        { id: ID.replace(/1$/, '2'), parts: [] },
      ],
    }),
  );
  // A BACK transition carries no `gates`: the elements do not share one shape.
  writeFileSync(
    join(tree, 'list-transitions.json'),
    JSON.stringify({
      transitions: [
        { kind: 'FORWARD', to: 'READY', gates: ['CRITERIA'] },
        { kind: 'BACK', to: 'REPORTED' },
      ],
    }),
  );
  // An APPROVAL criterion's predicate is `{}`, an ENTITY_STATUS one's is populated.
  writeFileSync(
    join(tree, 'list-criteria.json'),
    JSON.stringify({
      criteria: [
        { kind: 'APPROVAL', predicate: {} },
        { kind: 'ENTITY_STATUS', predicate: { entityId: ID, status: 'VERIFIED' } },
      ],
    }),
  );
  writeFileSync(
    join(tree, 'list-sizes.json'),
    JSON.stringify({
      entries: [
        { id: ID, size: 3, tags: ['a', 'b'] },
        { id: ID.replace(/1$/, '2'), size: 4, tags: ['c', 'd'] },
      ],
    }),
  );
  // A non-integer (pact-jvm's `number` matcher rejects exponent-form doubles such as Jackson's
  // `1.5E8`, ticket qits-2396) next to a plain integer: both must bind with the same `type`
  // matcher.
  writeFileSync(join(tree, 'get-numbers.json'), JSON.stringify({ ratio: 1.5, count: 3 }));
  // A bare scalar answer (qits-toggles' getToggleBoolean, ticket qits-3173): no path below the root.
  writeFileSync(join(tree, 'get-toggle.json'), 'false');
  return root;
}

describe('golden-master-pact', () => {
  let root: string;
  beforeEach(() => (root = project()));
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('reads a recorded answer, a fresh copy every call', () => {
    const masters = goldenMasters(PACKAGE, 'qits-demo', join(root, 'src'));
    const body = masters.body('a thing exists', 'getThing');
    body.name = 'changed';
    expect(masters.body('a thing exists', 'getThing').name).toBe('a');
    expect(examplePath(masters.operation('a thing exists', 'getThing'))).toBe(`/things/${ID}`);
  });

  it('reads a recorded text body verbatim, unparsed (ticket qits-2058)', () => {
    const masters = goldenMasters(PACKAGE, 'qits-demo', root);
    expect(masters.text('a thing exists', 'getThingPage')).toBe(THING_PAGE);
    expect(masters.text('a thing exists', 'getThing')).toBe(
      JSON.stringify({ id: ID, name: 'a', created: '2026-01-01T00:00:00Z', backup: null }),
    );
  });

  it('refuses text for an answer recorded without a body file', () => {
    expect(() =>
      goldenMasters(PACKAGE, 'qits-demo', root).text('a thing exists', 'getPicture'),
    ).toThrow(/qits-demo's golden master 'a thing exists' \/ getPicture has no recorded body file/);
  });

  it('refuses another provider, and an unknown operation', () => {
    expect(() =>
      goldenMasters(PACKAGE, 'qits-other', root).body('a thing exists', 'getThing'),
    ).toThrow(/qits-demo's golden masters, not qits-other's/);
    expect(() =>
      goldenMasters(PACKAGE, 'qits-demo', root).operation('a thing exists', 'nope'),
    ).toThrow(/record no 'nope'/);
  });

  it('writes interactions with references, provider states and matchers from the frozen lists', async () => {
    const masters = goldenMasters(PACKAGE, 'qits-demo', root);
    const dir = join(root, 'pacts');
    const pact = new PactV4({
      consumer: 'qits-demo-app',
      provider: 'qits-demo-service',
      dir,
      logLevel: 'warn',
    });
    const trigger = { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' } as const;
    const common = { provider: 'qits-demo-service', state: 'a thing exists', trigger };
    await addGoldenInteraction(pact, masters, {
      ...common,
      operationId: 'getThing',
      consumes: ['id', 'name', 'created', 'backup'],
    }).executeTest(async (server) =>
      expect((await fetch(`${server.url}/things/${ID}`)).status).toBe(200),
    );
    await addGoldenInteraction(pact, masters, {
      ...common,
      operationId: 'listThings',
      consumes: ['entries[].id', 'entries[].size'],
    }).executeTest(async (server) =>
      expect((await fetch(`${server.url}/things`)).status).toBe(200),
    );

    const written = JSON.parse(
      readFileSync(join(dir, 'qits-demo-app-qits-demo-service.json'), 'utf8'),
    );
    const get = written.interactions.find(
      (i: { description: string }) => i.description === 'open-thing: getThing',
    );
    const list = written.interactions.find(
      (i: { description: string }) => i.description === 'open-thing: listThings',
    );
    expect(get.comments.references).toEqual({
      'qits-call': { app: 'qits-demo-service', operationId: 'getThing' },
      'qits-trigger': { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' },
    });
    expect(get.providerStates).toEqual([{ name: 'a thing exists', params: { thingId: ID } }]);
    expect(get.request.generators.path.expression).toBe('/things/${thingId}');
    expect(list.request.generators).toBeUndefined();
    const rules = get.response.matchingRules.body;
    expect(rules['$.id'].matchers[0].match).toBe('regex');
    expect(rules['$.created'].matchers[0].match).toBe('regex');
    expect(rules['$.name'].matchers[0].match).toBe('type');
    expect(rules['$.backup']).toBeUndefined();
    // The state's entries sit in a list that holds others too: "contains", not "every element".
    expect(list.response.matchingRules.body['$.entries'].matchers[0].match).toBe('arrayContains');
  });

  describe('via', () => {
    const via = {
      repository: 'qits-demo-jslib',
      artifact: '@qits/demo',
      version: '2026.1020.1',
    } as const;

    /** Adds getThing, with `via` when given, and returns the interaction as written. */
    async function written(withVia?: typeof via) {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const dir = join(root, 'pacts-via');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId: 'getThing',
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' },
        consumes: ['name'],
        via: withVia,
      }).executeTest(async (server) => {
        await fetch(`${server.url}/things/${ID}`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      return JSON.parse(readFileSync(file, 'utf8')).interactions[0];
    }

    it('names the library as qits-via, and keeps the consumer as the trigger’s app', async () => {
      const references = (await written(via)).comments.references;
      expect(references['qits-via']).toEqual(via);
      // All three strings. The key order on disk is pact-core's (alphabetical), not the call order.
      expect(Object.values(references['qits-via']).every((v) => typeof v === 'string')).toBe(true);
      expect(references['qits-trigger'].app).toBe('qits-demo-app');
    });

    it('writes no qits-via without a via', async () => {
      expect(Object.keys((await written()).comments.references)).toEqual([
        'qits-call',
        'qits-trigger',
      ]);
    });
  });

  describe('routes', () => {
    const trigger = { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' } as const;
    let restore: () => void = () => undefined;
    afterEach(() => restore());

    /** Adds getThing with `routes` (when given) and returns its qits-trigger as written. */
    async function triggerOf(routes?: readonly string[], dirName = 'pacts-routes') {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const dir = join(root, dirName);
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId: 'getThing',
        trigger,
        consumes: ['name'],
        ...(routes ? { routes } : {}),
      }).executeTest(async (server) => {
        await fetch(`${server.url}/things/${ID}`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      return JSON.parse(readFileSync(file, 'utf8')).interactions[0].comments.references[
        'qits-trigger'
      ];
    }

    it('names the routes, sorted and without duplicates, as qits-trigger.route', async () => {
      expect(await triggerOf(['things/:id', 'boards/:id/things', 'things/:id'])).toEqual({
        ...trigger,
        route: 'boards/:id/things, things/:id',
      });
    });

    it('writes no route without routes, or with none', async () => {
      expect(await triggerOf()).toEqual(trigger);
      expect(await triggerOf([], 'pacts-routes-empty')).toEqual(trigger);
    });

    it('asks the lookup when the interaction names no routes', async () => {
      const asked: string[][] = [];
      restore = useRouteLookup((provider, state, operationId) => {
        asked.push([provider, state, operationId]);
        return ['things/:id'];
      });
      expect((await triggerOf()).route).toBe('things/:id');
      expect(asked).toEqual([['qits-demo-service', 'a thing exists', 'getThing']]);
      expect((await triggerOf(['boards'], 'pacts-routes-own'))['route']).toBe('boards');
      expect(await triggerOf([], 'pacts-routes-none')).toEqual(trigger);
      restore();
      expect(await triggerOf(undefined, 'pacts-routes-restored')).toEqual(trigger);
    });
  });

  describe('an answer that is not JSON', () => {
    const add = (
      pact: PactV4,
      response?: { contentType: string; body?: Uint8Array },
      consumes: readonly string[] = [],
    ) =>
      addGoldenInteraction(pact, goldenMasters(PACKAGE, 'qits-demo', root), {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId: 'getPicture',
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'show-picture' },
        consumes,
        response,
      });

    it('binds the status, the Content-Type and a body of that media type', async () => {
      const dir = join(root, 'pacts-blob');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await add(pact, { contentType: 'image/png', body: PNG }).executeTest(async (server) => {
        const answer = await fetch(`${server.url}/things/${ID}/picture`);
        expect(answer.headers.get('content-type')).toMatch(/^image\/png/);
        expect(Buffer.from(await answer.arrayBuffer()).equals(PNG)).toBe(true);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      const response = JSON.parse(readFileSync(file, 'utf8')).interactions[0].response;
      expect(response.status).toBe(200);
      expect(response.matchingRules.header['Content-Type'].matchers[0]).toEqual({
        match: 'regex',
        regex: 'image/png.*',
      });
      // The bytes are an example only: the body is bound by its media type.
      expect(response.matchingRules.body['$'].matchers[0]).toEqual({
        match: 'contentType',
        value: 'image/png',
      });
    });

    it('binds the status alone on an answer recorded without a body', async () => {
      const dir = join(root, 'pacts-status');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await add(pact).executeTest(async (server) => {
        await fetch(`${server.url}/things/${ID}/picture`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      const response = JSON.parse(readFileSync(file, 'utf8')).interactions[0].response;
      expect(response.body).toBeUndefined();
      expect(response.headers).toBeUndefined();
    });

    it('refuses another media type than the recorded one, and consumed paths', () => {
      const pact = new PactV4({ consumer: 'c-app', provider: 'p-service', dir: root });
      expect(() => add(pact, { contentType: 'image/jpeg' })).toThrow(
        'golden master a thing exists/getPicture: the consumer expects image/jpeg, the provider recorded image/png',
      );
      expect(() => add(pact, { contentType: 'image/png' }, ['id'])).toThrow(
        /a response that is not JSON has no body paths to consume/,
      );
      expect(() => add(pact, undefined, ['id'])).toThrow(/getPicture has no JSON body/);
    });
  });

  describe('path params as the generated client encodes them (ticket qits-2409)', () => {
    const trigger = { kind: 'ui', app: 'qits-demo-app', interaction: 'open-sbom' } as const;

    /** Adds `operationId` in `state` and makes the call to `sent` (default: the example). */
    async function written(
      operationId: string,
      sent?: string,
      dir = join(root, 'pacts-named'),
      state = 'named things exist',
    ) {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      const op = masters.operation(state, operationId);
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state,
        operationId,
        trigger,
        consumes: [],
      }).executeTest(async (server) => {
        await fetch(`${server.url}${sent ?? examplePath(op)}`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      return JSON.parse(readFileSync(file, 'utf8')).interactions[0];
    }

    it('examplePath encodes each param whole, and leaves the template and plain values as they are', () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const path = (operationId: string) =>
        examplePath(masters.operation('named things exist', operationId));
      expect(path('getMavenSbom')).toBe('/sboms/maven/eu.wohlben.qits%3Acontract-maven/-/2100.1.0');
      expect(path('getNpmSbom')).toBe('/sboms/npm/%40contract%2Fcontract-scoped/-/2100.1.0');
      expect(path('getFile')).toBe(
        '/files/v2100.1.0/src%2Fapp%2Fprojects%2F%5Bslug%5D%2Fpage.html',
      );
      // No reserved character: the same example as before.
      expect(examplePath(masters.operation('a thing exists', 'getThing'))).toBe(`/things/${ID}`);
    });

    it('pins the encoded example with a regex, under the same provider-state expression', async () => {
      const maven = await written('getMavenSbom');
      expect(maven.request.path).toBe('/sboms/maven/eu.wohlben.qits%3Acontract-maven/-/2100.1.0');
      expect(maven.request.generators.path).toEqual({
        type: 'ProviderState',
        expression: '/sboms/maven/${maven}/-/${version}',
      });
      expect(maven.request.matchingRules.path.matchers).toEqual([
        {
          match: 'regex',
          regex: '^/sboms/maven/eu\\.wohlben\\.qits%3Acontract-maven/-/2100\\.1\\.0$',
        },
      ]);
      const file = await written('getFile', undefined, join(root, 'pacts-file'));
      expect(file.request.generators.path.expression).toBe('/files/v${version}/${file}');
      expect(file.request.matchingRules.path.matchers).toEqual([
        {
          match: 'regex',
          regex: '^/files/v2100\\.1\\.0/src%2Fapp%2Fprojects%2F%5Bslug%5D%2Fpage\\.html$',
        },
      ]);
    });

    it('refuses the literal spelling a client would send without encoding', async () => {
      await expect(
        written(
          'getMavenSbom',
          '/sboms/maven/eu.wohlben.qits:contract-maven/-/2100.1.0',
          join(root, 'pacts-colon'),
        ),
      ).rejects.toThrow();
      await expect(
        written(
          'getNpmSbom',
          '/sboms/npm/@contract/contract-scoped/-/2100.1.0',
          join(root, 'pacts-at'),
        ),
      ).rejects.toThrow();
      await expect(
        written(
          'getFile',
          '/files/v2100.1.0/src/app/projects/%5Bslug%5D/page.html',
          join(root, 'pacts-slash'),
        ),
      ).rejects.toThrow();
      await expect(
        written(
          'getFile',
          '/files/v2100.1.0/src%2Fapp%2Fprojects%2F[slug]%2Fpage.html',
          join(root, 'pacts-bracket'),
        ),
      ).rejects.toThrow();
    });

    it('pins a path without reserved characters to its example too, under the same generator (qits-2511)', async () => {
      const request = (
        await written('getThing', undefined, join(root, 'pacts-plain'), 'a thing exists')
      ).request;
      expect(request).toEqual({
        method: 'GET',
        path: `/things/${ID}`,
        generators: { path: { type: 'ProviderState', expression: '/things/${thingId}' } },
        matchingRules: {
          path: { combine: 'AND', matchers: [{ match: 'regex', regex: `^/things/${ID}$` }] },
        },
      });
    });

    it('refuses a wrong path segment and a wrong id (qits-2511)', async () => {
      await expect(
        written('getThing', `/other/${ID}`, join(root, 'pacts-segment'), 'a thing exists'),
      ).rejects.toThrow();
      await expect(
        written('getThing', '/things/zzz', join(root, 'pacts-id'), 'a thing exists'),
      ).rejects.toThrow();
      await expect(
        written(
          'getThing',
          '/things/00000000-0000-4000-8000-000000000009',
          join(root, 'pacts-other-id'),
          'a thing exists',
        ),
      ).rejects.toThrow();
    });

    it('pins a query placeholder to its decoded example, under the same generator (qits-2511)', async () => {
      const project = await written(
        'listProjectThings',
        `/things?project=${PROJECT_ID}&limit=20`,
        join(root, 'pacts-query'),
        'a project exists',
      );
      expect(project.request.query).toEqual({ project: [PROJECT_ID], limit: ['20'] });
      expect(project.request.generators).toEqual({
        query: { project: { type: 'ProviderState', expression: '${projectId}' } },
      });
      expect(project.request.matchingRules).toEqual({
        query: {
          project: { combine: 'AND', matchers: [{ match: 'regex', regex: `^${PROJECT_ID}$` }] },
        },
      });
      // The mock server compares a query value decoded: the encoded and the literal spelling of a
      // reserved character both match, and the regex escapes the example's `.`.
      const maven = await written(
        'findSboms',
        `/sboms?coordinate=${encodeURIComponent(NAMED.maven)}`,
        join(root, 'pacts-query-encoded'),
      );
      expect(maven.request.matchingRules.query.coordinate.matchers).toEqual([
        { match: 'regex', regex: '^eu\\.wohlben\\.qits:contract-maven$' },
      ]);
    });

    it('refuses a wrong query value (qits-2511)', async () => {
      await expect(
        written(
          'listProjectThings',
          '/things?project=other&limit=20',
          join(root, 'pacts-query-other'),
          'a project exists',
        ),
      ).rejects.toThrow();
      await expect(
        written(
          'findSboms',
          '/sboms?coordinate=eu.wohlben.qits:contract-other',
          join(root, 'pacts-query-coordinate'),
        ),
      ).rejects.toThrow();
    });

    it('leaves a query value as recorded: it is not a path param', async () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      expect(exampleQuery(masters.operation('named things exist', 'findSboms'))).toEqual({
        coordinate: NAMED.maven,
      });
      const named = await written('findSboms', `/sboms?coordinate=${NAMED.maven}`);
      expect(named.request.query).toEqual({ coordinate: [NAMED.maven] });
    });
  });

  describe('request headers (ticket qits-2805)', () => {
    const trigger = { kind: 'ui', app: 'qits-demo-app', interaction: 'open-mine' } as const;

    /** Adds getMine, calls it with `headers`, and returns the interaction as written. */
    async function written(headers: Record<string, string>, dir: string) {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a caller signed in',
        operationId: 'getMine',
        trigger,
        consumes: ['name'],
      }).executeTest(async (server) => {
        await fetch(`${server.url}/mine`, { headers });
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      return JSON.parse(readFileSync(file, 'utf8')).interactions[0];
    }

    it('reads the recorded request headers, and exampleHeaders fills in the state’s values', () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const op = masters.operation('a caller signed in', 'getMine');
      expect(op.headers).toEqual({
        Authorization: '{authorization}',
        'X-Tenant': 'tenant {tenant}',
        'X-Plain': 'yes',
      });
      expect(exampleHeaders(op)).toEqual({
        Authorization: BEARER,
        'X-Tenant': 'tenant qits',
        'X-Plain': 'yes',
      });
      expect(masters.operation('a thing exists', 'getThing').headers).toEqual({});
      expect(exampleHeaders(masters.operation('a thing exists', 'getThing'))).toEqual({});
      expect(() => exampleHeaders(masters.operation('a caller signed in', 'getOther'))).toThrow(
        "state 'a caller signed in' has no param 'missing'",
      );
    });

    it('sends each header, a templated one as a provider-state expression with the state’s value', async () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const request = (
        await written(
          exampleHeaders(masters.operation('a caller signed in', 'getMine')),
          join(root, 'pacts-headers'),
        )
      ).request;
      expect(request.headers).toEqual({
        Authorization: [BEARER],
        'X-Tenant': ['tenant qits'],
        'X-Plain': ['yes'],
      });
      expect(request.generators).toEqual({
        header: {
          Authorization: { type: 'ProviderState', expression: '${authorization}' },
          'X-Tenant': { type: 'ProviderState', expression: 'tenant ${tenant}' },
        },
      });
      expect(request.matchingRules.header.Authorization.matchers).toEqual([{ match: 'type' }]);
      expect(request.matchingRules.header['X-Plain']).toBeUndefined();
    });

    it('refuses a call without a recorded header', async () => {
      await expect(
        written({ 'X-Tenant': 'tenant qits', 'X-Plain': 'yes' }, join(root, 'pacts-no-bearer')),
      ).rejects.toThrow();
    });

    it('refuses a header naming a param the state lacks', () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const pact = new PactV4({ consumer: 'c-app', provider: 'p-service', dir: root });
      expect(() =>
        addGoldenInteraction(pact, masters, {
          provider: 'p-service',
          state: 'a caller signed in',
          operationId: 'getOther',
          trigger,
          consumes: [],
        }),
      ).toThrow("state 'a caller signed in' has no param 'missing'");
    });
  });

  describe('params in a request body (ticket qits-5952)', () => {
    const params = { container: 'c.1', node: 'node-7' };
    /** A param as a whole value, in part of a string, nested, in a member name, and literals. */
    const RECORDED = {
      container: '{container}',
      label: 'on {node}: {container}',
      nested: { list: ['plain', { 'at.node': '{node}' }], count: 2, none: null },
      ['env-{node}']: 'yes',
      shell: 'bash',
    };
    const SENT = {
      container: 'c.1',
      label: 'on node-7: c.1',
      nested: { list: ['plain', { 'at.node': 'node-7' }], count: 2, none: null },
      'env-node-7': 'yes',
      shell: 'bash',
    };

    /** Masters whose one write sends `body`. */
    function sending(body: unknown): GoldenMasters {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      return {
        ...masters,
        operation: (state, operationId) => ({
          ...masters.operation(state, operationId),
          params,
          path: '/terminals',
          body: body as GoldenOperation['body'],
        }),
      };
    }

    const add = (masters: GoldenMasters, dir: string) =>
      addGoldenInteraction(
        new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir }),
        masters,
        {
          provider: 'qits-demo-service',
          state: 'a thing exists',
          operationId: 'finishThing',
          trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-terminal' },
          consumes: [],
        },
      );

    /** Calls the write recorded with `body` as `sent`, and returns the request as written. */
    async function written(body: unknown, sent: unknown) {
      const dir = mkdtempSync(join(root, 'pacts-body-'));
      await add(sending(body), dir).executeTest(async (server) => {
        await fetch(`${server.url}/terminals`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sent),
        });
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      return JSON.parse(readFileSync(file, 'utf8')).interactions[0].request;
    }

    const op = (body: unknown) => sending(body).operation('a thing exists', 'finishThing');

    it('exampleBody fills in the state’s values at any depth, and leaves the recording alone', () => {
      const recorded = op(RECORDED);
      expect(exampleBody(recorded)).toEqual(SENT);
      expect(recorded.body).toEqual(RECORDED);
      expect(exampleBody(op(undefined))).toBeUndefined();
    });

    it('writes a generator for each value with a param, pinned to its example', async () => {
      const request = await written(RECORDED, exampleBody(op(RECORDED)));
      expect(request.body.content).toEqual(SENT);
      const at = "$.nested.list[1]['at.node']";
      expect(request.generators).toEqual({
        body: {
          '$.container': { type: 'ProviderState', expression: '${container}' },
          '$.label': { type: 'ProviderState', expression: 'on ${node}: ${container}' },
          [at]: { type: 'ProviderState', expression: '${node}' },
        },
      });
      const pinned = (regex: string) => ({
        combine: 'AND',
        matchers: [{ match: 'regex', regex }],
      });
      expect(request.matchingRules.body).toEqual({
        '$.container': pinned('^c\\.1$'),
        '$.label': pinned('^on node-7: c\\.1$'),
        [at]: pinned('^node-7$'),
      });
    });

    it.each<[string, unknown]>([
      ['another id', { ...SENT, container: 'c.2' }],
      ['an id the unescaped example would match', { ...SENT, container: 'cx1' }],
      ['the literal placeholder', { ...SENT, container: '{container}' }],
      ['another id in part of a string', { ...SENT, label: 'on node-8: c.1' }],
      [
        'another nested id',
        { ...SENT, nested: { ...SENT.nested, list: ['plain', { 'at.node': 'node-8' }] } },
      ],
      ['another literal', { ...SENT, shell: 'sh' }],
      ['a missing field', { ...SENT, shell: undefined }],
      ['an additional field', { ...SENT, extra: true }],
    ])('refuses %s', async (_, sent) => {
      await expect(written(RECORDED, sent)).rejects.toThrow();
    });

    it('writes a body without a param as before: exact, without rules or generators', async () => {
      const literal = { target: 'DONE', gates: ['a', { n: 1, x: null }], text: 'not {a param}' };
      const request = await written(literal, literal);
      expect(request.body.content).toEqual(literal);
      expect(request.generators).toBeUndefined();
      expect(request.matchingRules?.body).toBeUndefined();
    });

    it('passes a value that already is a matcher unchanged', async () => {
      const matcher = MatchersV3.fromProviderState('${container}', 'c.1');
      expect(exampleBody(op({ container: matcher }))).toEqual({ container: matcher });
      const request = await written({ container: matcher }, { container: 'anything' });
      expect(request.body.content).toEqual({ container: 'c.1' });
      expect(request.generators.body).toEqual({
        '$.container': { type: 'ProviderState', expression: '${container}' },
      });
      expect(request.matchingRules.body['$.container'].matchers).toEqual([{ match: 'type' }]);
    });

    it('refuses a param the state lacks, in a value and in a member name', () => {
      const lacks = "state 'a thing exists' has no param 'missing'";
      for (const body of [{ a: [{ b: 'x {missing}' }] }, { '{missing}': 1 }]) {
        expect(() => exampleBody(op(body))).toThrow(lacks);
        expect(() => add(sending(body), root)).toThrow(lacks);
      }
    });

    it('refuses a recorded form with a param', () => {
      expect(() => add(sending('container={container}'), root)).toThrow(
        'golden master a thing exists/finishThing: the request body is one string with a {param} placeholder, which a JSON body cannot send',
      );
    });
  });

  describe('consumes', () => {
    /** Adds one interaction, makes its call, and returns the interaction as written. */
    async function written(
      operationId: string,
      consumes: readonly string[],
      lists?: Record<string, ListLength>,
    ) {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const dir = join(root, 'pacts');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      const op = masters.operation('a thing exists', operationId);
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId,
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' },
        consumes,
        ...(lists ? { lists } : {}),
      }).executeTest(async (server) => {
        await fetch(`${server.url}${examplePath(op)}`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      return JSON.parse(readFileSync(file, 'utf8')).interactions[0];
    }

    it('matches a list mixing empty and filled arrays as "contains one of each"', async () => {
      const mixed = await written('listMixed', ['entries[].id', 'entries[].parts[].size']);
      const rule = mixed.response.matchingRules.body['$.entries'].matchers[0];
      expect(rule.match).toBe('arrayContains');
      expect(rule.variants).toHaveLength(2);
    });

    /** The `arrayContains` variants of the rule at `path`, as `{ index, rules }`. */
    function variants(
      interaction: { response: { matchingRules: { body: object } } },
      path: string,
    ) {
      const body = interaction.response.matchingRules.body as Record<
        string,
        { matchers: { match: string; variants?: { index: number; rules: object }[] }[] }
      >;
      expect(body[path].matchers).toHaveLength(1);
      expect(body[path].matchers[0].match).toBe('arrayContains');
      return body[path].matchers[0].variants ?? [];
    }

    it('matches an array whose elements differ in their keys by each shape’s own template', async () => {
      const list = await written('listTransitions', ['transitions']);
      // Not "each like the first": that would demand the FORWARD's `gates` of the BACK.
      expect(Object.keys(list.response.matchingRules.body)).toEqual(['$.transitions']);
      expect(list.response.body.content).toEqual({
        transitions: [
          { kind: 'FORWARD', to: 'READY', gates: ['CRITERIA'] },
          { kind: 'BACK', to: 'REPORTED' },
        ],
      });
      const [forward, back] = variants(list, '$.transitions');
      expect(forward.index).toBe(0);
      expect(Object.keys(forward.rules).sort()).toEqual([
        '$.gates',
        '$.gates[*]',
        '$.kind',
        '$.to',
      ]);
      // The BACK is bound field by field too, without the `gates` it does not carry.
      expect(back.index).toBe(1);
      expect(back.rules).toEqual({
        '$.kind': { combine: 'AND', matchers: [{ match: 'type' }] },
        '$.to': { combine: 'AND', matchers: [{ match: 'type' }] },
      });
    });

    it('matches an empty-object element next to a populated one by each shape’s own template', async () => {
      const list = await written('listCriteria', ['criteria']);
      expect(list.response.body.content.criteria[0]).toEqual({ kind: 'APPROVAL', predicate: {} });
      const [approval, status] = variants(list, '$.criteria');
      expect(approval.rules).toEqual({
        '$.kind': { combine: 'AND', matchers: [{ match: 'type' }] },
      });
      // The frozen lists still apply inside a variant.
      expect(Object.keys(status.rules).sort()).toEqual([
        '$.kind',
        '$.predicate.entityId',
        '$.predicate.status',
      ]);
      expect(
        (status.rules as Record<string, { matchers: { match: string }[] }>)['$.predicate.entityId']
          .matchers[0].match,
      ).toBe('regex');
    });

    it('matches a homogeneous array as "exactly the recorded count, each like the first"', async () => {
      const list = await written('listSizes', ['entries']);
      expect(list.response.body.content).toEqual({
        entries: [
          { id: ID, size: 3, tags: ['a', 'a'] },
          { id: ID, size: 3, tags: ['a', 'a'] },
        ],
      });
      const rules = list.response.matchingRules.body;
      expect(Object.keys(rules).sort()).toEqual([
        '$.entries',
        '$.entries[*].id',
        '$.entries[*].size',
        '$.entries[*].tags',
        '$.entries[*].tags[*]',
      ]);
      expect(rules['$.entries'].matchers).toEqual([{ match: 'type', min: 2, max: 2 }]);
      expect(rules['$.entries[*].id'].matchers[0].match).toBe('regex');
      expect(rules['$.entries[*].size'].matchers[0].match).toBe('type');
      expect(rules['$.entries[*].tags'].matchers[0]).toEqual({ match: 'type', min: 2, max: 2 });
    });

    describe('lists (ticket qits-3132)', () => {
      it('binds a list named atLeastOne as "at least one, each like the first"', async () => {
        const list = await written('listSizes', ['entries'], { '$.entries': 'atLeastOne' });
        // The mock still answers the recorded count.
        expect(list.response.body.content.entries).toHaveLength(2);
        const rules = list.response.matchingRules.body;
        expect(rules['$.entries'].matchers).toEqual([{ match: 'type', min: 1 }]);
        expect(rules['$.entries[*].id'].matchers[0].match).toBe('regex');
        // A list not named keeps its recorded length.
        expect(rules['$.entries[*].tags'].matchers[0]).toEqual({ match: 'type', min: 2, max: 2 });
      });

      it('takes the dotted spelling and a nested list', async () => {
        const list = await written('listSizes', ['entries'], { 'entries[].tags': 'atLeastOne' });
        const rules = list.response.matchingRules.body;
        expect(rules['$.entries'].matchers).toEqual([{ match: 'type', min: 2, max: 2 }]);
        // One rule per element of the outer list, as with the exact length: each one "at least 1".
        expect(rules['$.entries[*].tags'].matchers[0]).toEqual({ match: 'type', min: 1 });
      });

      it('throws for a path that is no non-empty array in the consumed body', () => {
        const masters = goldenMasters(PACKAGE, 'qits-demo', root);
        const pact = new PactV4({
          consumer: 'qits-demo-app',
          provider: 'qits-demo-service',
          dir: join(root, 'pacts-lists'),
        });
        const add = (lists: Record<string, ListLength>) => () =>
          addGoldenInteraction(pact, masters, {
            provider: 'qits-demo-service',
            state: 'a thing exists',
            operationId: 'listSizes',
            trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' },
            consumes: ['entries[].size'],
            lists,
          });
        expect(add({ '$.nope': 'atLeastOne' })).toThrow(
          /lists '\$\.nope', which is no non-empty array/,
        );
        expect(add({ 'entries[].size': 'atLeastOne' })).toThrow(/no non-empty array/);
      });
    });

    it('binds a non-integer and an integer number with the same type matcher (qits-2396)', async () => {
      // pact-jvm's `number` matcher rejects exponent-form doubles such as Jackson's `1.5E8`; a
      // plain `type` match has no such restriction.
      const thing = await written('getNumbers', ['ratio', 'count']);
      expect(thing.response.body.content).toEqual({ ratio: 1.5, count: 3 });
      const rules = thing.response.matchingRules.body;
      expect(rules['$.ratio'].matchers).toEqual([{ match: 'type' }]);
      expect(rules['$.count'].matchers).toEqual([{ match: 'type' }]);
    });

    it('requests with the query the recording was made with', async () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      expect(masters.operation('a thing exists', 'listRecent').query).toEqual({ limit: '20' });
      expect(masters.operation('a thing exists', 'listThings').query).toEqual({});
      const dir = join(root, 'pacts');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId: 'listRecent',
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-things' },
        consumes: ['entries[].id'],
      }).executeTest(async (server) => {
        await fetch(`${server.url}/things?limit=20`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      const request = JSON.parse(readFileSync(file, 'utf8')).interactions[0].request;
      expect(request.query).toEqual({ limit: ['20'] });
    });

    it('sends the example value for a query placeholder, with a generator to re-derive it', async () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      expect(masters.operation('a project exists', 'listProjectThings').query).toEqual({
        project: '{projectId}',
        limit: '20',
      });
      const dir = join(root, 'pacts-project');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a project exists',
        operationId: 'listProjectThings',
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-things' },
        consumes: ['entries[].id'],
      }).executeTest(async (server) => {
        await fetch(`${server.url}/things?project=${PROJECT_ID}&limit=20`);
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      const request = JSON.parse(readFileSync(file, 'utf8')).interactions[0].request;
      // The placeholder becomes its example value, with a generator to re-derive it at verify time;
      // the plain value stays a plain string and gets no generator.
      expect(request.query).toEqual({ project: [PROJECT_ID], limit: ['20'] });
      expect(request.generators.query.project).toEqual({
        type: 'ProviderState',
        expression: '${projectId}',
      });
      expect(request.generators.query.limit).toBeUndefined();
    });

    it('refuses a query placeholder naming a param the state lacks', () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const pact = new PactV4({ consumer: 'c-app', provider: 'p-service', dir: root });
      expect(() =>
        addGoldenInteraction(pact, masters, {
          provider: 'p-service',
          state: 'a project exists',
          operationId: 'listUnknownProjectThings',
          trigger: { kind: 'ui', app: 'c-app', interaction: 'open-things' },
          consumes: ['entries[].id'],
        }),
      ).toThrow("state 'a project exists' has no param 'missingId'");
    });

    it('exampleQuery substitutes every placeholder, and throws naming a missing param', () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      expect(exampleQuery(masters.operation('a project exists', 'listProjectThings'))).toEqual({
        project: PROJECT_ID,
        limit: '20',
      });
      expect(exampleQuery(masters.operation('a thing exists', 'listThings'))).toEqual({});
      expect(() =>
        exampleQuery(masters.operation('a project exists', 'listUnknownProjectThings')),
      ).toThrow("state 'a project exists' has no param 'missingId'");
    });

    describe('list query values (ticket qits-5896)', () => {
      const trigger = { kind: 'ui', app: 'qits-demo-app', interaction: 'open-things' } as const;

      async function writtenList(operationId: string, queryString: string, dirName: string) {
        const masters = goldenMasters(PACKAGE, 'qits-demo', root);
        const dir = join(root, dirName);
        const pact = new PactV4({
          consumer: 'qits-demo-app',
          provider: 'qits-demo-service',
          dir,
          logLevel: 'warn',
        });
        await addGoldenInteraction(pact, masters, {
          provider: 'qits-demo-service',
          state: 'two projects exist',
          operationId,
          trigger,
          consumes: ['entries[].id'],
        }).executeTest(async (server) => {
          await fetch(`${server.url}/things?${queryString}`);
        });
        const file = join(dir, 'qits-demo-app-qits-demo-service.json');
        return JSON.parse(readFileSync(file, 'utf8')).interactions[0];
      }

      it('shallow-clones list query values from the cached index', () => {
        const masters = goldenMasters(PACKAGE, 'qits-demo', root);
        const first = masters.operation('two projects exist', 'listByLiteralTags');
        expect(first.query).toEqual({ tag: ['one', 'two'], active: 'true' });
        (first.query['tag'] as string[]).push('mutated');
        expect(masters.operation('two projects exist', 'listByLiteralTags').query).toEqual({
          tag: ['one', 'two'],
          active: 'true',
        });
      });

      it('exampleQuery substitutes placeholders in list values, preserves order, and throws on missing params', () => {
        const masters = goldenMasters(PACKAGE, 'qits-demo', root);
        expect(exampleQuery(masters.operation('two projects exist', 'listByLiteralTags'))).toEqual({
          tag: ['one', 'two'],
          active: 'true',
        });
        expect(
          exampleQuery(masters.operation('two projects exist', 'listSingleProjectList')),
        ).toEqual({
          order: 'tree',
          project: ['beta.two'],
        });
        expect(exampleQuery(masters.operation('two projects exist', 'listTwoProjects'))).toEqual({
          order: 'tree',
          active: 'true',
          project: ['alpha', 'beta.two'],
        });
        expect(exampleQuery(masters.operation('two projects exist', 'listMixedProjects'))).toEqual({
          project: ['pinned', 'alpha', 'extra-beta.two'],
        });
        expect(() =>
          exampleQuery(masters.operation('two projects exist', 'listMissingInList')),
        ).toThrow("state 'two projects exist' has no param 'missingSlug'");
      });

      it('binds an all-literal list query and rejects wrong values or wrong count', async () => {
        const interaction = await writtenList(
          'listByLiteralTags',
          'tag=one&tag=two&active=true',
          'pacts-list-literal',
        );
        expect(interaction.request.query).toEqual({ tag: ['one', 'two'], active: ['true'] });
        expect(interaction.request.generators).toBeUndefined();
        expect(interaction.request.matchingRules).toBeUndefined();

        await expect(
          writtenList('listByLiteralTags', 'tag=one&tag=three&active=true', 'pacts-list-lit-bad'),
        ).rejects.toThrow();
        await expect(
          writtenList('listByLiteralTags', 'tag=one&active=true', 'pacts-list-lit-short'),
        ).rejects.toThrow();
        await expect(
          writtenList(
            'listByLiteralTags',
            'tag=one&tag=two&tag=three&active=true',
            'pacts-list-lit-long',
          ),
        ).rejects.toThrow();
      });

      it('binds a 1-element templated list query with a generator and regex pin, and rejects wrong value or count', async () => {
        const interaction = await writtenList(
          'listSingleProjectList',
          'order=tree&project=beta.two',
          'pacts-list-single-param',
        );
        expect(interaction.request.query).toEqual({
          order: ['tree'],
          project: ['beta.two'],
        });
        expect(interaction.request.generators).toEqual({
          query: {
            project: { type: 'ProviderState', expression: '${secondProjectSlug}' },
          },
        });
        expect(interaction.request.matchingRules).toEqual({
          query: {
            project: {
              combine: 'AND',
              matchers: [{ match: 'regex', regex: '^beta\\.two$' }],
            },
          },
        });

        await expect(
          writtenList('listSingleProjectList', 'order=tree&project=other', 'pacts-list-single-bad'),
        ).rejects.toThrow();
        await expect(
          writtenList(
            'listSingleProjectList',
            'order=tree&project=betaXtwo',
            'pacts-list-single-dot',
          ),
        ).rejects.toThrow();
        await expect(
          writtenList(
            'listSingleProjectList',
            'order=tree&project=beta.two&project=beta.two',
            'pacts-list-single-long',
          ),
        ).rejects.toThrow();
      });

      it('fails fast on a multi-element list query containing placeholders', () => {
        const masters = goldenMasters(PACKAGE, 'qits-demo', root);
        const pact = new PactV4({ consumer: 'c-app', provider: 'p-service', dir: root });
        expect(() =>
          addGoldenInteraction(pact, masters, {
            provider: 'p-service',
            state: 'two projects exist',
            operationId: 'listTwoProjects',
            trigger,
            consumes: ['entries[].id'],
          }),
        ).toThrow(
          "golden master two projects exist/listTwoProjects: query parameter 'project' is a multi-element list containing a {param} placeholder, which Pact V4 / pact_ffi cannot bind because query generators and matching rules are keyed once per parameter name",
        );
        expect(() =>
          addGoldenInteraction(pact, masters, {
            provider: 'p-service',
            state: 'two projects exist',
            operationId: 'listMixedProjects',
            trigger,
            consumes: ['entries[].id'],
          }),
        ).toThrow(
          "golden master two projects exist/listMixedProjects: query parameter 'project' is a multi-element list containing a {param} placeholder, which Pact V4 / pact_ffi cannot bind because query generators and matching rules are keyed once per parameter name",
        );
      });

      it('refuses a list query placeholder naming a param the state lacks', () => {
        const masters = goldenMasters(PACKAGE, 'qits-demo', root);
        const pact = new PactV4({ consumer: 'c-app', provider: 'p-service', dir: root });
        expect(() =>
          addGoldenInteraction(pact, masters, {
            provider: 'p-service',
            state: 'two projects exist',
            operationId: 'listMissingInList',
            trigger,
            consumes: ['entries[].id'],
          }),
        ).toThrow("state 'two projects exist' has no param 'missingSlug'");
      });
    });

    it('sends a write’s recorded JSON body', async () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      expect(masters.operation('a thing exists', 'finishThing').body).toEqual({ target: 'DONE' });
      expect(masters.operation('a thing exists', 'getThing').body).toBeUndefined();
      const dir = join(root, 'pacts-write');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId: 'finishThing',
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'finish-thing' },
        consumes: ['name'],
      }).executeTest(async (server) => {
        const op = masters.operation('a thing exists', 'finishThing');
        await fetch(`${server.url}/things/${op.params['thingId'] ?? ID}/transition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'DONE' }),
        });
      });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      const request = JSON.parse(readFileSync(file, 'utf8')).interactions[0].request;
      expect(request.method).toBe('POST');
      expect(request.body.content).toEqual({ target: 'DONE' });
    });

    it('binds only the paths the consumer reads', async () => {
      const get = await written('getThing', ['name']);
      expect(get.response.body.content).toEqual({ name: 'a' });
      expect(Object.keys(get.response.matchingRules.body)).toEqual(['$.name']);
    });

    it('binds only the consumed fields of array elements', async () => {
      const list = await written('listThings', ['entries[].size']);
      expect(list.response.body.content).toEqual({ entries: [{ size: 3 }] });
      expect(list.response.matchingRules.body['$.entries[*].id']).toBeUndefined();
      // The state's entries sit in a list that holds others too: "contains", not "every element".
      expect(list.response.matchingRules.body['$.entries'].matchers[0].match).toBe('arrayContains');
    });

    it('binds array elements without their fields', async () => {
      const list = await written('listThings', ['entries[]']);
      expect(list.response.body.content).toEqual({ entries: [{}] });
    });

    it('binds the status only when nothing is consumed', async () => {
      const get = await written('getThing', []);
      expect(get.response.status).toBe(200);
      expect(get.response.body).toBeUndefined();
      expect(get.response.headers).toBeUndefined();
    });

    it('binds a bare scalar answer whole with $, and the mock server answers it (qits-3173)', async () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const dir = join(root, 'pacts');
      const pact = new PactV4({ consumer: 'qits-demo-app', provider: 'qits-demo-service', dir });
      let answer: { contentType: string | null; body: unknown } | undefined;
      await addGoldenInteraction(pact, masters, {
        provider: 'qits-demo-service',
        state: 'a thing exists',
        operationId: 'getToggle',
        trigger: { kind: 'ui', app: 'qits-demo-app', interaction: 'open-thing' },
        consumes: ['$'],
      }).executeTest(async (server) => {
        const response = await fetch(`${server.url}/toggles/${ID}`);
        answer = { contentType: response.headers.get('content-type'), body: await response.json() };
      });
      expect(answer).toEqual({ contentType: 'application/json', body: false });
      const file = join(dir, 'qits-demo-app-qits-demo-service.json');
      const { response } = JSON.parse(readFileSync(file, 'utf8')).interactions[0];
      expect(response.body.content).toBe(false);
      expect(response.body.contentType).toBe('application/json');
      expect(response.matchingRules.body).toEqual({
        $: { combine: 'AND', matchers: [{ match: 'type' }] },
      });
      expect(response.matchingRules.header['Content-Type'].matchers[0]).toMatchObject({
        match: 'regex',
        regex: 'application/json.*',
      });
    });

    it('reads $ as the whole body and the JSONPath spellings as the dotted ones', async () => {
      expect((await written('getThing', ['$'])).response.body.content).toEqual({
        id: ID,
        name: 'a',
        created: '2026-01-01T00:00:00Z',
        backup: null,
      });
      rmSync(join(root, 'pacts'), { recursive: true, force: true });
      const list = await written('listThings', ['$.entries[*].size']);
      expect(list.response.body.content).toEqual({ entries: [{ size: 3 }] });
    });

    it('refuses a path the recorded body does not hold', () => {
      const masters = goldenMasters(PACKAGE, 'qits-demo', root);
      const pact = new PactV4({ consumer: 'c-app', provider: 'p-service', dir: root });
      const add = (consumes: readonly string[]) =>
        addGoldenInteraction(pact, masters, {
          provider: 'p-service',
          state: 'a thing exists',
          operationId: 'listThings',
          trigger: { kind: 'ui', app: 'c-app', interaction: 'open-thing' },
          consumes,
        });
      expect(() => add(['entries[].colour'])).toThrow(
        "golden master a thing exists/listThings: consumes 'entries[].colour', which the recorded body does not hold",
      );
      expect(() => add(['entries.id'])).toThrow(/consumes 'entries.id'/);
    });
  });

  it('compares the written pact with the committed one, ignoring metadata and order', () => {
    const generated = join(root, 'generated.json');
    const committed = join(root, 'pacts', 'committed.json');
    const pact = (metadata: string, ...descriptions: string[]) =>
      JSON.stringify({
        metadata: { v: metadata },
        interactions: descriptions.map((description) => ({ description })),
      });
    writeFileSync(generated, pact('1', 'a', 'b'));

    expect(() => assertPactFile(generated, committed, 'QITS_TEST_UPDATE')).toThrow(
      /does not exist/,
    );
    process.env['QITS_TEST_UPDATE'] = 'true';
    try {
      assertPactFile(generated, committed, 'QITS_TEST_UPDATE');
    } finally {
      delete process.env['QITS_TEST_UPDATE'];
    }
    writeFileSync(committed, pact('2', 'b', 'a'));
    expect(() => assertPactFile(generated, committed, 'QITS_TEST_UPDATE')).not.toThrow();
    writeFileSync(committed, pact('1', 'a'));
    expect(() => assertPactFile(generated, committed, 'QITS_TEST_UPDATE')).toThrow(/differs/);
  });

  describe('assertPactFile and the qits-via version', () => {
    const pact = (version: string, name = 'a') =>
      JSON.stringify({
        metadata: {},
        interactions: [
          {
            description: 'open: getThing',
            comments: {
              references: {
                'qits-via': { repository: 'qits-demo-jslib', artifact: '@qits/demo', version },
              },
            },
            response: { body: { name } },
          },
          { description: 'open: listThings' },
        ],
      });
    let generated: string;
    let committed: string;
    beforeEach(() => {
      generated = join(root, 'generated.json');
      committed = join(root, 'committed.json');
    });
    afterEach(() => vi.restoreAllMocks());

    it('rewrites a difference in the version alone, and says so', () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      writeFileSync(generated, pact('2'));
      writeFileSync(committed, pact('1'));
      expect(() => assertPactFile(generated, committed, 'QITS_TEST_UPDATE')).not.toThrow();
      expect(readFileSync(committed, 'utf8')).toBe(pact('2'));
      expect(info).toHaveBeenCalledWith(`qits-via version refreshed 1 → 2 (${committed})`);
    });

    it('still fails on any other difference, the version changed or not', () => {
      writeFileSync(committed, pact('1'));
      writeFileSync(generated, pact('2', 'b'));
      expect(() => assertPactFile(generated, committed, 'QITS_TEST_UPDATE')).toThrow(/differs/);
      writeFileSync(generated, pact('1', 'b'));
      expect(() => assertPactFile(generated, committed, 'QITS_TEST_UPDATE')).toThrow(/differs/);
      expect(readFileSync(committed, 'utf8')).toBe(pact('1'));
    });
  });
});

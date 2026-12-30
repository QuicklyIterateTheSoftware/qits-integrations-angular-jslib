/// <reference types="node" />
/**
 * Golden masters and consumer pacts (epic qits-546), for any consumer of any qits provider.
 *
 * A qits provider records its real answer for each (provider state, operation) and publishes the
 * tree as an npm package: `golden-masters/index.json` plus one JSON file per answer. This file:
 *
 * - reads that package from `node_modules` ({@link goldenMasters}), so plain specs can `flush(...)`
 *   a recorded answer instead of a hand-written one: a JSON body parsed (`body()`), or a text body
 *   (an `.html` or `.txt` file) verbatim (`text()`, ticket qits-2058);
 * - adds a Pact V4 interaction for a recorded answer to a `@pact-foundation/pact` `PactV4`
 *   ({@link addGoldenInteraction}), with matchers from the index's `frozen` lists;
 * - compares the pact a run wrote with the committed one ({@link assertPactFile}; one spec's part of
 *   a file several specs write: `assertPactPart` in `pact-part.ts`).
 *
 * THE PACT BINDS ONLY WHAT THE CONSUMER READS. The golden master holds the provider's whole answer;
 * each interaction names the body paths its consumer actually reads (`consumes`), and the pact's
 * body holds those and nothing else. Every other field stays free for the provider to change.
 * `consumes: ['$']` binds the whole body: the way to bind an answer that is a bare scalar (a JSON
 * `false`), which has no path below the root. `consumes: []` means the consumer relies on the status alone: the pact then has no body and no
 * `Content-Type`. An answer that is not JSON (a blob's bytes) is recorded without a body; its
 * interaction names the media type it expects (`response`), and the pact binds that `Content-Type`
 * and, given example bytes, a body of that media type.
 *
 * An interaction names the ROUTES it happens on, when known (`routes`, or the lookup set with
 * {@link useRouteLookup}; ticket qits-1946), as `comments.references.qits-trigger.route`: the
 * matched route patterns, sorted and joined with `, `. Without any, the interaction has no `route`.
 *
 * A call a LIBRARY makes on the consumer's behalf names the library too (`via`, written as
 * `comments.references.qits-via`); the comparison with the committed pact ignores the library's
 * version label, and refreshes it in place.
 *
 * Pacts name both sides by REPOSITORY name (`qits-landing-app`, `qits-projects-service`), so a
 * component's frontend and backend stay distinct; the committed file is
 * `pacts/<consumer>_<provider>.json`. This file knows no provider, consumer or package by name;
 * the caller passes them. It depends only on
 * Node and `@pact-foundation/pact`.
 *
 * MATCHERS COME FROM THE `frozen` LISTS, NEVER FROM A VALUE'S SHAPE:
 *
 * - `frozen.ids`: a uuid regex;
 * - `frozen.instants`: an ISO-8601 regex;
 * - `frozen.strings` and every other leaf, numbers included: a type match (`like`, never
 *   `number` — pact-jvm's `number` rejects exponent-form doubles such as Jackson's `1.5E8`,
 *   ticket qits-2396);
 * - a leaf that is null where it was recorded: exactly `null`;
 * - `frozen.listFilteredTo`: `arrayContaining`, one variant per shape: the answer contains the
 *   state's entries, among whatever else the provider holds ("contains", never "every element");
 * - an array whose elements all share one shape: exactly the recorded number of elements, each
 *   matched against the first;
 * - any other array: `arrayContaining` as well, one variant per shape, each variant that shape's
 *   own template: the answer holds at least one element of every recorded shape, in any order.
 *
 * A SHAPE is everything a template binds apart from the values: which keys each object has, which
 * leaves are null, strings, numbers or booleans, and, recursively, every nested array's elements.
 * Elements that differ in any of these cannot share a template: "each like the first" demands the
 * first element's keys of every element (a BACK transition has no `gates`, an APPROVAL criterion's
 * `predicate` is `{}` where an ENTITY_STATUS one's is populated), and Pact has no "type or null"
 * (a PROJECT repository has no `component`). Not positional either: the provider answers some
 * lists in no guaranteed order (its recorder sorts them, and the index does not say which), so
 * matching element `[i]` against recorded element `[i]` would bind an order nobody promised.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  MatchersV3,
  type PactV4,
  type ProviderStateInjectedValue,
  type TemplateHeaders,
  type TemplateQuery,
} from '@pact-foundation/pact';
import type { RouteLookup } from './route-ledger';
import {
  maskViaVersions,
  reportViaRefresh,
  sortedInteractions,
  type PactInteraction,
} from './pact-compare';

/** pact-js does not export its V4 builder types; this is what `willRespondWith` returns. */
type V4InteractionWithResponse = ReturnType<
  ReturnType<ReturnType<PactV4['addInteraction']>['withRequest']>['willRespondWith']
>;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** One recorded query parameter value: a single string, or a list for a repeated parameter. */
export type GoldenQueryValue = string | readonly string[];

/** One recorded (state, operation), as the index describes it. */
export interface GoldenOperation {
  readonly state: string;
  readonly params: Readonly<Record<string, string>>;
  readonly operationId: string;
  readonly method: string;
  /** The path template, with `{param}` keys of `params`. */
  readonly path: string;
  /** The query the recording was made with (`?limit=20`, or repeated values as a list); empty when it had none. */
  readonly query: Readonly<Record<string, GoldenQueryValue>>;
  /**
   * The JSON body the recording sent (a write's request), its strings and member names with
   * `{param}` placeholders of `params`; undefined when it sent none.
   */
  readonly body: Json | undefined;
  /**
   * The request headers the recording sent, by name, values with `{param}` placeholders of
   * `params` (`Authorization: {authorization}`, ticket qits-2805); empty when it sent none.
   */
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
  /**
   * The recorded body's file; null when the answer has no recorded body (a 204, a blob's bytes). A
   * JSON body's file is `.json`; a text body's (ticket qits-2058) is the text itself, such as `.html`
   * or `.txt`.
   */
  readonly file: string | null;
  /** The response headers the provider recorded because consumers read them, by name. */
  readonly responseHeaders: Readonly<Record<string, string>>;
  readonly ids: ReadonlySet<string>;
  readonly instants: ReadonlySet<string>;
  readonly listFilteredTo: string | null;
}

interface Index {
  formatVersion: number;
  provider: string;
  states: {
    name: string;
    params?: Record<string, string>;
    operations: {
      operationId: string;
      method: string;
      path: string;
      query?: Record<string, GoldenQueryValue>;
      body?: Json;
      headers?: Record<string, string>;
      status: number;
      responseHeaders?: Record<string, string>;
      file: string | null;
      frozen?: { ids?: string[]; instants?: string[]; listFilteredTo?: string | null };
    }[];
  }[];
}

/** One provider's golden masters, read from its npm package. */
export interface GoldenMasters {
  /** The index entry; throws naming the state and operation when there is none. */
  operation(state: string, operationId: string): GoldenOperation;
  /**
   * The recorded body. A fresh copy every call, so a spec may change it freely. Throws when the
   * answer was recorded without a JSON body (`file: null`).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON by default, so specs read fields without casts
  body<T = any>(state: string, operationId: string): T;
  /**
   * The recorded body as text, verbatim and unparsed (ticket qits-2058): for an answer the consumer
   * reads as text (HttpClient's `responseType: 'text'`), such as a recorded `.html` or `.txt` file.
   * Angular's `TestRequest.flush` passes a string through to a text request as it is, where it would
   * JSON-stringify an object, so a spec flushes exactly what the provider recorded. Throws when the
   * answer was recorded without a body file (`file: null`).
   */
  text(state: string, operationId: string): string;
}

/**
 * The golden masters in the npm package `packageName` (a devDependency, so qits-maintenance bumps
 * it), looked up in `node_modules` from `from` (default: the cwd) upwards. `provider` is the name
 * the package's index carries; a package for another provider is refused.
 */
export function goldenMasters(
  packageName: string,
  provider: string,
  from: string = process.cwd(),
): GoldenMasters {
  let root: string | undefined;
  let index: Index | undefined;

  const tree = (): string => {
    if (root) return root;
    for (let dir = resolve(from); ; dir = dirname(dir)) {
      const candidate = join(dir, 'node_modules', packageName, 'golden-masters');
      if (existsSync(join(candidate, 'index.json'))) return (root = candidate);
      if (dirname(dir) === dir) {
        throw new Error(`no ${packageName} in any node_modules above ${from}: run npm ci`);
      }
    }
  };

  const read = (): Index => {
    if (index) return index;
    const loaded = JSON.parse(readFileSync(join(tree(), 'index.json'), 'utf8')) as Index;
    if (loaded.formatVersion !== 1) {
      throw new Error(
        `${packageName} is index formatVersion ${loaded.formatVersion}; this reads 1`,
      );
    }
    if (loaded.provider !== provider) {
      throw new Error(
        `${packageName} holds ${loaded.provider}'s golden masters, not ${provider}'s`,
      );
    }
    return (index = loaded);
  };

  const operation = (state: string, operationId: string): GoldenOperation => {
    const node = read().states.find((s) => s.name === state);
    const op = node?.operations.find((o) => o.operationId === operationId);
    if (!node || !op) {
      throw new Error(
        `${provider}'s golden masters record no '${operationId}' in state '${state}'`,
      );
    }
    return {
      state,
      params: { ...(node.params ?? {}) },
      operationId,
      method: op.method,
      path: op.path,
      query: Object.fromEntries(
        Object.entries(op.query ?? {}).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : [...value],
        ]),
      ),
      body: op.body,
      headers: { ...(op.headers ?? {}) },
      status: op.status,
      file: op.file,
      responseHeaders: { ...(op.responseHeaders ?? {}) },
      ids: new Set(op.frozen?.ids ?? []),
      instants: new Set(op.frozen?.instants ?? []),
      listFilteredTo: op.frozen?.listFilteredTo ?? null,
    };
  };

  return {
    operation,
    body: (state, operationId) => {
      const file = operation(state, operationId).file;
      if (file === null) {
        throw new Error(
          `${provider}'s golden master '${state}' / ${operationId} has no JSON body: the answer is empty or not JSON`,
        );
      }
      return JSON.parse(readFileSync(join(tree(), file), 'utf8'));
    },
    text: (state, operationId) => {
      const file = operation(state, operationId).file;
      if (file === null) {
        throw new Error(
          `${provider}'s golden master '${state}' / ${operationId} has no recorded body file: the answer is empty or not text`,
        );
      }
      return readFileSync(join(tree(), file), 'utf8');
    },
  };
}

/**
 * `template`'s `{param}` placeholders replaced by the state's example values, each written through
 * `spell` (verbatim by default).
 */
function withExampleParams(
  template: string,
  op: GoldenOperation,
  spell: (value: string) => string = (value) => value,
): string {
  return template.replace(/\{(\w+)}/g, (_, name: string) => {
    const value = op.params[name];
    if (value === undefined) throw new Error(`state '${op.state}' has no param '${name}'`);
    return spell(value);
  });
}

/**
 * The path with every `{param}` replaced by the state's example value, `encodeURIComponent`ed: the
 * bytes the consumer's generated client sends (ticket qits-2409). That client (hey-api's
 * `client-angular`) encodes each simple-style path param whole and ignores `allowReserved`, so
 * `eu.wohlben.qits:x` goes out as `eu.wohlben.qits%3Ax` and `@qits/angular` as `%40qits%2Fangular`.
 * A literal example let a pact stand for a request no consumer makes. The template's own text is
 * kept as it is, and a value without a reserved character comes out unchanged.
 */
export function examplePath(op: GoldenOperation): string {
  return withExampleParams(op.path, op, encodeURIComponent);
}

/**
 * The query with every `{param}` in each value (or each element of a list value) replaced by the
 * state's example value, verbatim: a query value is not a path param, and the client's query
 * serialiser spells it on its own terms.
 */
export function exampleQuery(op: GoldenOperation): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(op.query).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? withExampleParams(value, op)
        : value.map((item) => withExampleParams(item, op)),
    ]),
  );
}

/**
 * The request headers with every `{param}` in each value replaced by the state's example value,
 * verbatim (ticket qits-2805): what the consumer's call sends in the pact spec, such as the state's
 * own `Authorization`. A header is a requirement on the mock server, so a spec whose interaction
 * carries one sends exactly these.
 */
export function exampleHeaders(op: GoldenOperation): Record<string, string> {
  return Object.fromEntries(
    Object.entries(op.headers).map(([name, value]) => [name, withExampleParams(value, op)]),
  );
}

/**
 * The recorded JSON request body with every `{param}` replaced by the state's example value,
 * verbatim, in strings at any depth and in member names (ticket qits-5952): what the consumer's call
 * sends in the pact spec. The mock server refuses any other body. A fresh copy; `undefined` when the
 * recording sent no body.
 */
export function exampleBody(op: GoldenOperation): GoldenOperation['body'] {
  if (op.body === undefined) return undefined;
  return mapBody(op.body, op, (value) => withExampleParams(value, op)) as Json;
}

/**
 * `value`, part of a recorded request body, with each string that holds a `{param}` through
 * `templated`, and each member name with its example. Anything else stays as recorded, and so does
 * an object that already is a Pact matcher: its `expression` holds `${param}`, no placeholder.
 */
function mapBody(value: Json, op: GoldenOperation, templated: (value: string) => unknown): unknown {
  if (typeof value === 'string') return /\{\w+}/.test(value) ? templated(value) : value;
  if (Array.isArray(value)) return value.map((item) => mapBody(item, op, templated));
  if (value === null || typeof value !== 'object' || 'pact:matcher:type' in value) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => [
      withExampleParams(name, op),
      mapBody(child, op, templated),
    ]),
  );
}

/** What caused a call, as `comments.references.qits-trigger` names it. */
export type Trigger =
  | { readonly kind: 'ui'; readonly app: string; readonly interaction: string }
  | { readonly kind: 'operation'; readonly app: string; readonly operationId: string }
  | { readonly kind: 'event'; readonly app: string; readonly event: string }
  | { readonly kind: 'schedule'; readonly app: string; readonly schedule: string };

/** The trigger's own name: the UI interaction, operation, event or schedule. */
function triggerName(trigger: Trigger): string {
  switch (trigger.kind) {
    case 'ui':
      return trigger.interaction;
    case 'operation':
      return trigger.operationId;
    case 'event':
      return trigger.event;
    case 'schedule':
      return trigger.schedule;
  }
}

/**
 * The library a call goes through (ticket qits-1284, the JS side of qits-1163): for a pact of a call
 * a library makes on behalf of the consuming app, which library, and which version of it the app
 * pins. Written as `comments.references.qits-via`, in this key order, all strings, as the Java
 * `eu.wohlben.qits.pact.consumer.Via` writes it.
 */
export interface Via {
  /** The library's repository name, as a pact names it (`qits-ui-components-jslib`). */
  readonly repository: string;
  /** The library's package coordinate: the npm name (`@qits/ui-components`), or maven's `groupId:artifactId`. */
  readonly artifact: string;
  /** The version of `artifact` the consuming app resolves. */
  readonly version: string;
}

/**
 * An answer that is not JSON (a blob's bytes, an image), as the consumer reads it. Its golden master
 * records no body (`file: null`), so the interaction binds the status, the `Content-Type` and, given
 * `body`, that a body of that media type comes back, never the bytes themselves.
 */
export interface NonJsonResponse {
  /**
   * The media type the consumer expects (`image/png`). The pact matches the answer's `Content-Type`
   * as this media type followed by anything; when the recording holds a `Content-Type`, it is the
   * example and must name the same media type.
   */
  readonly contentType: string;
  /**
   * Example bytes the mock server answers with. The pact binds them by media type only (Pact's
   * content-type matcher), so they must be a valid instance of `contentType`. Omitted: the answer
   * binds no body, only the header.
   */
  readonly body?: Uint8Array;
}

/** One interaction to add: which recorded answer, who calls it, and what caused the call. */
export interface GoldenInteraction {
  /** The provider's repository name, as the pact and `qits-call.app` name it. */
  readonly provider: string;
  readonly state: string;
  readonly operationId: string;
  readonly trigger: Trigger;
  /**
   * The body paths the consumer reads, and so the only ones the pact binds. Dot-separated keys;
   * `[]` after a key steps into the elements of an array:
   *
   * - `project.name`: that field (a whole object or array, if that is what it holds);
   * - `entries[].project.id`: that field in every element of `entries`;
   * - `entries[]`: the elements themselves, without any of their fields (the consumer counts them);
   * - `$`: the whole body. This is how an answer that is a bare scalar (`false`, `42`, `"x"`) is
   *   bound: the pact's body is that value under a type match at `$`.
   *
   * The JSONPath spellings are accepted too: `$.project.name`, `$.entries[*].project.id`.
   *
   * `[]` (empty): the consumer reads the status only, so the pact has no body. A path that is not
   * in the recorded body throws. Must be `[]` with {@link response}.
   */
  readonly consumes: readonly string[];
  /**
   * The library the call goes through, when a library makes it on the consumer's behalf: the
   * interaction then carries `qits-via` as well. `trigger.app` stays the consumer.
   */
  readonly via?: Via;
  /** Set for an answer that is not JSON; see {@link NonJsonResponse}. */
  readonly response?: NonJsonResponse;
  /**
   * The route patterns the call happens on (`projects/:slug/repositories`), written sorted, without
   * duplicates and joined with `, ` as `qits-trigger.route`. Omitted: the lookup set with
   * {@link useRouteLookup} answers, if any. Empty: no `route`, as without either.
   */
  readonly routes?: readonly string[];
  /**
   * How long a recorded list may be, per list (ticket qits-3132): the list's body path, in the
   * spellings {@link consumes} takes (`repositories`, `$.repositories`, `$.entries[*].tags`), to
   * {@link ListLength}. A list not named here keeps the recorded length exactly. A named path that
   * is not a non-empty array in the consumed body throws.
   */
  readonly lists?: Readonly<Record<string, ListLength>>;
}

/**
 * How a list named in {@link GoldenInteraction.lists} is bound. `atLeastOne`: at least one element,
 * each like the first recorded one (`atLeastOneLike`), so the provider may add or drop entries; the
 * mock still answers the recorded count. A list whose elements differ in shape, or the
 * `listFilteredTo` list, is matched "contains one of each" either way, which pins no length.
 */
export type ListLength = 'atLeastOne';

let routeLookup: RouteLookup | undefined;

/**
 * Sets where {@link addGoldenInteraction} finds an interaction's routes when it names none: called
 * with the interaction's provider, state and operationId. Usually the ledger the browser specs
 * write, set once in a module every pact spec imports: `useRouteLookup(routeLedger('src/testing/browser/routes.json'))`.
 * Returns a function that puts the previous lookup back; `undefined` removes it.
 */
export function useRouteLookup(lookup: RouteLookup | undefined): () => void {
  const previous = routeLookup;
  routeLookup = lookup;
  return () => {
    routeLookup = previous;
  };
}

/**
 * Adds the interaction for a recorded answer to `pact` and returns it ready for `executeTest`. It
 * carries:
 *
 * - the provider state with its params;
 * - each recorded request header (ticket qits-2805), a value with a `{param}` as a provider-state
 *   expression whose example is the state's value ({@link providerStateHeaders}), any other as the
 *   plain string recorded; the consumer's call must send them ({@link exampleHeaders});
 * - the path, and each query value, as a provider-state expression only when it holds a `{param}`
 *   (pact-jvm resolves a parameterless expression to a path that misses the route); a query value
 *   without a placeholder is sent as the plain string it was recorded with. The path's example is
 *   {@link examplePath}, each param encoded as the client sends it, and each templated path and
 *   query value is pinned to its example (see {@link providerStatePath} and
 *   {@link providerStateQuery});
 * - a write's recorded JSON body, matched exactly: a string with a `{param}`, at any depth, as a
 *   provider-state expression pinned to its example too (ticket qits-5952,
 *   {@link providerStateBody}); the consumer's call must send it ({@link exampleBody});
 * - the recorded status, and the parts of the recorded body named in `consumes`, under matchers
 *   (see the file comment);
 * - `comments.references`: `qits-call` (provider and operation) and `qits-trigger`, which the
 *   provider's verification requires, with `route` when the interaction has routes (`routes`, or
 *   the {@link useRouteLookup} lookup), and `qits-via` (repository, artifact, version) when `via`
 *   is set;
 * - for a `response` that is not JSON: its `Content-Type` and, given example bytes, a body of that
 *   media type, in place of a JSON body.
 *
 * The description is `<trigger>: <operationId>`, so one call made by two triggers is two
 * interactions.
 */
export function addGoldenInteraction(
  pact: PactV4,
  masters: GoldenMasters,
  {
    provider,
    state,
    operationId,
    trigger,
    consumes,
    via,
    response: nonJson,
    routes,
    lists = {},
  }: GoldenInteraction,
): V4InteractionWithResponse {
  const op = masters.operation(state, operationId);
  if (nonJson && consumes.length) {
    throw new Error(
      `golden master ${state}/${operationId}: a response that is not JSON has no body paths to consume`,
    );
  }
  // Read only when consumed: a status-only interaction may stand on an answer recorded without a body.
  const body = consumes.length
    ? consumed(masters.body<Json>(state, operationId), consumes, op)
    : undefined;
  const atLeastOne = listPaths(body, lists, op);
  const contentType = nonJson ? nonJsonContentType(nonJson.contentType, op) : undefined;
  const path = providerStatePath(op);
  let interaction = pact
    .addInteraction()
    .given(state, { ...op.params })
    .uponReceiving(`${triggerName(trigger)}: ${operationId}`)
    .reference('qits-call', 'app', provider)
    .reference('qits-call', 'operationId', operationId);
  for (const [key, value] of Object.entries(trigger)) {
    interaction = interaction.reference('qits-trigger', key, value);
  }
  const on = [...new Set(routes ?? routeLookup?.(provider, state, operationId) ?? [])].sort();
  if (on.length) interaction = interaction.reference('qits-trigger', 'route', on.join(', '));
  if (via) {
    interaction = interaction
      .reference('qits-via', 'repository', via.repository)
      .reference('qits-via', 'artifact', via.artifact)
      .reference('qits-via', 'version', via.version);
  }
  const query = op.query;
  const headers = op.headers;
  const sent = op.body;
  // The request as recorded: its headers, its query and a write's JSON body, each value with a
  // `{param}` as a provider-state expression, and every other one matched exactly.
  const request =
    Object.keys(query).length || Object.keys(headers).length || sent !== undefined
      ? interaction.withRequest(op.method, path, (builder) => {
          if (Object.keys(headers).length) builder.headers(providerStateHeaders(op));
          if (Object.keys(query).length) builder.query(providerStateQuery(op));
          if (sent !== undefined) builder.jsonBody(providerStateBody(op));
        })
      : interaction.withRequest(op.method, path);
  return request.willRespondWith(op.status, (response) => {
    if (nonJson && contentType) {
      response.headers({ 'Content-Type': contentType });
      if (nonJson.body) response.body(nonJson.contentType, Buffer.from(nonJson.body));
      return;
    }
    if (body === undefined) return;
    response
      .headers({ 'Content-Type': MatchersV3.regex('application/json.*', 'application/json') })
      .jsonBody(matched(body, '$', op, atLeastOne));
  });
}

/**
 * The request path of `op` (ticket qits-2409): the plain recorded path when it holds no `{param}`,
 * otherwise the provider-state expression (`${param}` for each placeholder) with
 * {@link examplePath}, the encoded spelling, as the example the consumer's mock server expects,
 * pinned by {@link pinnedToExample}.
 *
 * qits-2409 pinned only a path whose example encoding changes, and left every other one under
 * `fromProviderState` so its pact stayed byte-identical. That matcher is a `type` match, though,
 * and the mock server then accepts any path at all: `/things/zzz` and `/other/thing` both passed
 * against an example of `/things/<uuid>` (ticket qits-2511). So every templated path carries its
 * generator under a regex matching exactly the encoded example. The mock server matches that regex
 * against the raw request path, so a wrong segment, a wrong id and the literal spelling of an
 * encoded param all fail to match.
 *
 * The expression interpolates the provider's values unencoded, because encoding them there would
 * change nothing on the wire: pact-jvm's verifier (`ProviderClient`, 4.6.21) URL-decodes the
 * generated path and re-encodes it per segment, so it sends `%3A` for `:`, `%40` for `@` and `%5B`
 * for `[` whatever spelling the pact holds (a literal `%3A` in the expression, or an
 * already-encoded state param, comes out `%3A` too, never `%253A`). It also decodes `%2F` to a
 * separator, so no pact makes it replay an encoded `/`: that one spelling stays unverified.
 */
function providerStatePath(op: GoldenOperation): string | ProviderStateInjectedValue<string> {
  if (!/\{\w+}/.test(op.path)) return op.path;
  return pinnedToExample(op.path.replace(/\{(\w+)}/g, '$${$1}'), examplePath(op));
}

function providerStateQueryValue(
  value: string,
  example: string,
): string | ProviderStateInjectedValue<string> {
  return /\{\w+}/.test(value)
    ? pinnedToExample(value.replace(/\{(\w+)}/g, '$${$1}'), example)
    : value;
}

/**
 * `op.query`, with each value that holds a `{param}` turned into a provider-state expression, its
 * example from {@link exampleQuery} pinned by {@link pinnedToExample}; a value without one is sent
 * as the plain string (or plain string list) recorded.
 *
 * A recorded list value is bound directly when all of its elements are literals (e.g.
 * `tag: ['one', 'two']`) or when it has a single templated element (`project: ['{projectSlug}']`).
 * A multi-element list containing any `{param}` placeholder throws: Pact V4 / `pact_ffi` keys
 * query generators and matching rules once per parameter name rather than per element, so binding
 * it would silently collapse per-element generators.
 *
 * The pin is on the decoded value (ticket qits-2511): the mock server decodes a query value before
 * it matches, so `?q=a%20b%3Ac%2Fd` and `?q=a+b:c/d` both match `^a b:c/d$`, and a regex on the
 * encoded spelling matches neither. Under `fromProviderState`'s `type` match it accepted any value
 * at all, `?project=other` against an example of `qits`.
 */
function providerStateQuery(op: GoldenOperation): TemplateQuery {
  const example = exampleQuery(op);
  return Object.fromEntries(
    Object.entries(op.query).map(([key, value]) => {
      const exampleValue = example[key];
      if (typeof value === 'string') {
        return [key, providerStateQueryValue(value, exampleValue as string)];
      }
      const hasPlaceholder = value.some((item) => /\{\w+}/.test(item));
      if (!hasPlaceholder) {
        return [key, [...value]];
      }
      if (value.length === 1) {
        const exampleList = exampleValue as string[];
        return [key, [providerStateQueryValue(value[0], exampleList[0])]];
      }
      throw new Error(
        `golden master ${op.state}/${op.operationId}: query parameter '${key}' is a multi-element list containing a {param} placeholder, which Pact V4 / pact_ffi cannot bind because query generators and matching rules are keyed once per parameter name`,
      );
    }),
  );
}

/**
 * `op.headers`, each value that holds a `{param}` as `fromProviderState` with its
 * {@link exampleHeaders} value as the example (ticket qits-2805); a value without one is sent as the
 * plain string recorded.
 *
 * The provider's verifier replays the expression with the value its state returns, so it calls as
 * the state's own caller (the bearer the golden master was recorded with), never as a default one.
 * Unlike a path or a query value the header is not pinned to its example: the mock server takes any
 * value of the header, but requires the header itself, so a consumer that sends no credential fails.
 */
function providerStateHeaders(op: GoldenOperation): TemplateHeaders {
  const example = exampleHeaders(op);
  return Object.fromEntries(
    Object.entries(op.headers).map(([name, value]) => [
      name,
      /\{\w+}/.test(value)
        ? MatchersV3.fromProviderState(value.replace(/\{(\w+)}/g, '$${$1}'), example[name])
        : value,
    ]),
  );
}

/**
 * `op.body`, each string that holds a `{param}`, at any depth, as a provider-state expression pinned
 * to its example by {@link pinnedToExample} (ticket qits-5952), so the provider's verifier sends the
 * ids its own state returns; everything else is matched exactly, as recorded. Sent as it is, the
 * pact held the placeholder itself, or an id that only the recording knew.
 *
 * Not `fromProviderState`: its `type` match lets the mock server take any string. A member name
 * takes its example, because Pact has no generator for a name. A body that is one string is a
 * recorded form, which a JSON body cannot send, so one with a `{param}` throws.
 */
function providerStateBody(op: GoldenOperation): unknown {
  const { body } = op;
  if (typeof body === 'string' && /\{\w+}/.test(body)) {
    throw new Error(
      `golden master ${op.state}/${op.operationId}: the request body is one string with a {param} placeholder, which a JSON body cannot send`,
    );
  }
  return mapBody(body as Json, op, (value) =>
    pinnedToExample(value.replace(/\{(\w+)}/g, '$${$1}'), withExampleParams(value, op)),
  );
}

/**
 * The provider-state `expression` with `example` as its value, matched by a regex on exactly that
 * example (ticket qits-2511). The generator is the one `fromProviderState` writes, so pact-jvm,
 * which replays a request from its generators and ignores its matching rules, verifies the same
 * request as before; only the consumer's mock server, which reads the matching rules, now refuses
 * any other value where the `type` match took them all.
 */
function pinnedToExample(expression: string, example: string): ProviderStateInjectedValue<string> {
  return {
    ...MatchersV3.regex(`^${example.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, example),
    'pact:generator:type': 'ProviderState',
    expression,
  };
}

/**
 * The `Content-Type` matcher of an answer that is not JSON: `media` followed by anything (a
 * `; charset=…`), with the recorded header as the example where there is one. Throws when the
 * recording names another media type: the consumer would expect what the provider does not send.
 */
function nonJsonContentType(
  media: string,
  op: GoldenOperation,
): ReturnType<typeof MatchersV3.regex> {
  const name = Object.keys(op.responseHeaders).find((h) => h.toLowerCase() === 'content-type');
  const recorded = name === undefined ? undefined : op.responseHeaders[name];
  if (
    recorded !== undefined &&
    recorded.split(';')[0].trim().toLowerCase() !== media.toLowerCase()
  ) {
    throw new Error(
      `golden master ${op.state}/${op.operationId}: the consumer expects ${media}, the provider recorded ${recorded}`,
    );
  }
  return MatchersV3.regex(`${media.replace(/[^A-Za-z0-9/-]/g, '\\$&')}.*`, recorded ?? media);
}

/** The paths of `consumes` as a tree: which keys to keep, and what to keep in array elements. */
interface Pick {
  /** The whole value here is read. */
  whole: boolean;
  readonly keys: Map<string, Pick>;
  /** Set when the value here is an array whose elements are read. */
  elements?: Pick;
}

const pick = (): Pick => ({ whole: false, keys: new Map() });

/**
 * One path's steps: a key, or `[]` for the elements of an array. Accepts the dotted form
 * (`entries[].id`) and JSONPath (`$.entries[*].id`); `$` alone is no steps, the whole body (as the
 * Java `PactBodies.steps` does).
 */
function steps(path: string): string[] {
  let p = path.replaceAll('[*]', '[]');
  if (p === '$') return [];
  if (p.startsWith('$.')) p = p.slice(2);
  else if (p.startsWith('$[')) p = p.slice(1);
  const out: string[] = [];
  for (const segment of p.split('.')) {
    const match = /^([^[\]]*)((?:\[\])*)$/.exec(segment);
    if (!match || (!match[1] && !match[2])) throw new Error(`consumes '${path}' is not a path`);
    if (match[1]) out.push(match[1]);
    for (let i = 0; i < match[2].length / 2; i++) out.push('[]');
  }
  return out;
}

/**
 * The recorded `body` cut down to the paths of `consumes`, or `undefined` when it is empty. Throws
 * when a path is not in the body, naming the state, the operation and the path.
 */
function consumed(body: Json, consumes: readonly string[], op: GoldenOperation): Json | undefined {
  if (consumes.length === 0) return undefined;
  const root = pick();
  for (const path of consumes) {
    const walk = steps(path);
    if (!holds(body, walk)) {
      throw new Error(
        `golden master ${op.state}/${op.operationId}: consumes '${path}', which the recorded body does not hold`,
      );
    }
    let node = root;
    for (const step of walk) {
      node = step === '[]' ? (node.elements ??= pick()) : (node.keys.get(step) ?? set(node, step));
    }
    // `entries[]` reads the elements, not their fields: only a path ending in a key (or `$`, the
    // empty walk) reads it whole.
    if (walk.length === 0 || walk[walk.length - 1] !== '[]') node.whole = true;
  }
  return project(body, root);
}

function set(node: Pick, key: string): Pick {
  const child = pick();
  node.keys.set(key, child);
  return child;
}

/** Whether `value` holds the path `walk`: in at least one element, where it crosses an array. */
function holds(value: Json, walk: readonly string[]): boolean {
  if (walk.length === 0) return true;
  const [step, ...rest] = walk;
  // An empty array holds every path below it: there is nothing recorded there to bind.
  if (step === '[]') {
    return Array.isArray(value) && (value.length === 0 || value.some((v) => holds(v, rest)));
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return step in value && holds(value[step], rest);
}

/** `value` with only what `node` keeps. An object element read without fields becomes `{}`. */
function project(value: Json, node: Pick): Json {
  if (node.whole || value === null) return value;
  if (Array.isArray(value)) {
    const elements = node.elements;
    return elements ? value.map((v) => project(v, elements)) : value;
  }
  if (typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [key, child] of node.keys) {
      if (key in value) out[key] = project(value[key], child);
    }
    return out;
  }
  return value;
}

const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const ISO_INSTANT =
  '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,9})?)?(Z|[+-]\\d{2}:?\\d{2})$';

/**
 * The paths of `lists` as {@link matched} spells them (`$.entries[*].tags`). Throws when one names
 * no non-empty array in the consumed `body`: a typo or an empty recording would otherwise leave the
 * list pinned without a word.
 */
function listPaths(
  body: Json | undefined,
  lists: Readonly<Record<string, ListLength>>,
  op: GoldenOperation,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [path, length] of Object.entries(lists)) {
    if (length !== 'atLeastOne') {
      throw new Error(
        `golden master ${op.state}/${op.operationId}: lists '${path}' is not 'atLeastOne'`,
      );
    }
    const walk = steps(path);
    if (body === undefined || !reaches(body, walk).some((v) => Array.isArray(v) && v.length > 0)) {
      throw new Error(
        `golden master ${op.state}/${op.operationId}: lists '${path}', which is no non-empty array in the consumed body`,
      );
    }
    out.add('$' + walk.map((step) => (step === '[]' ? '[*]' : `.${step}`)).join(''));
  }
  return out;
}

/** Every value at the path `walk` in `value`, through every element where it crosses an array. */
function reaches(value: Json, walk: readonly string[]): Json[] {
  if (walk.length === 0) return [value];
  const [step, ...rest] = walk;
  if (step === '[]') return Array.isArray(value) ? value.flatMap((v) => reaches(v, rest)) : [];
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !(step in value)) {
    return [];
  }
  return reaches(value[step], rest);
}

/** The recorded `value` at `path`, wrapped in matchers; a list in `atLeastOne` is not pinned. */
function matched(
  value: Json,
  path: string,
  op: GoldenOperation,
  atLeastOne: ReadonlySet<string>,
): unknown {
  if (value === null) return null;
  if (Array.isArray(value)) return matchedArray(value, path, op, atLeastOne);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        matched(child, `${path}.${key}`, op, atLeastOne),
      ]),
    );
  }
  if (op.ids.has(path)) return MatchersV3.regex(UUID, String(value));
  if (op.instants.has(path)) return MatchersV3.regex(ISO_INSTANT, String(value));
  return MatchersV3.like(value);
}

/**
 * A recorded array, wrapped in matchers. Elements of one {@link shape} share one template.
 *
 * - An array whose elements all share one shape is "exactly the recorded count, each like the
 *   template", or "at least one, each like the template" when its path is in `atLeastOne`.
 * - The `listFilteredTo` array is the state's own entries in a list that also holds whatever else
 *   the provider has: it is matched as "contains an element of each shape" (`arrayContaining`),
 *   never "every element looks like this", because the other entries may look different.
 * - Any other array holds elements of more than one shape, so no single template fits them all:
 *   it is matched the same way, each variant by its own shape's template, nested arrays included.
 */
function matchedArray(
  values: Json[],
  path: string,
  op: GoldenOperation,
  atLeastOne: ReadonlySet<string>,
): unknown {
  if (values.length === 0) return [];
  const element = `${path}[*]`;
  const shapes = new Map<string, Json>();
  for (const value of values) {
    const key = shape(value);
    if (!shapes.has(key)) shapes.set(key, value);
  }
  if (path === op.listFilteredTo || shapes.size > 1) {
    return MatchersV3.arrayContaining(
      ...[...shapes.values()].map((v) => matched(v, element, op, atLeastOne)),
    );
  }
  const template = matched(values[0], element, op, atLeastOne);
  if (atLeastOne.has(path)) return MatchersV3.atLeastOneLike(template, values.length);
  return MatchersV3.constrainedArrayLike(template, values.length, values.length, values.length);
}

/**
 * Everything the template made from `value` binds apart from the values themselves: the object's
 * keys (in a fixed order), each leaf's type or null, and each nested array's elements in order.
 * Two values of one shape are matched by one template; values of different shapes are not.
 */
function shape(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(shape).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${shape(value[key])}`).join(',')}}`;
  }
  return typeof value;
}

/**
 * Compares the pact a run wrote (`generated`) with the committed one (`committed`), ignoring
 * `metadata` (it names library versions) and interaction order. Throws on a difference, so a
 * changed pact is committed in the same change. With `<updateSwitch>=true` in the environment it
 * copies `generated` over `committed` instead.
 *
 * A difference confined to `comments.references.qits-via.version` (see {@link Via}) does not fail:
 * the version is masked on both sides, and when nothing else differs `generated` is copied over
 * `committed` and `qits-via version refreshed <old> → <new>` logged. A library bump is no contract
 * change; only the committed label lagged.
 */
export function assertPactFile(generated: string, committed: string, updateSwitch: string): void {
  if (!existsSync(generated)) throw new Error(`the run wrote no pact at ${generated}`);
  if (process.env[updateSwitch] === 'true') {
    mkdirSync(dirname(committed), { recursive: true });
    writeFileSync(committed, readFileSync(generated));
    return;
  }
  const read = (file: string): { interactions: PactInteraction[]; [key: string]: unknown } =>
    JSON.parse(readFileSync(file, 'utf8'));
  const normal = ({ interactions, ...rest }: ReturnType<typeof read>, mask: boolean): string => {
    delete rest['metadata'];
    const sorted = sortedInteractions(mask ? maskViaVersions(interactions) : interactions);
    return JSON.stringify({ ...rest, interactions: sorted });
  };
  const fresh = read(generated);
  const current = existsSync(committed) ? read(committed) : undefined;
  if (current && normal(fresh, false) === normal(current, false)) return;
  if (current && normal(fresh, true) === normal(current, true)) {
    writeFileSync(committed, readFileSync(generated));
    reportViaRefresh(committed, current.interactions, fresh.interactions);
    return;
  }
  throw new Error(
    `${committed} ${current ? 'differs from what the pact specs generate' : 'does not exist'}. ` +
      `If the change is intended, regenerate it in this change: ${updateSwitch}=true npm test`,
  );
}

import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import {
  ASTWithSource,
  Call,
  Conditional,
  ImplicitReceiver,
  LiteralArray,
  LiteralMap,
  LiteralPrimitive,
  PrefixNot,
  PropertyRead,
  RecursiveAstVisitor,
  ThisReceiver,
  TmplAstRecursiveVisitor,
  parseTemplate,
  tmplAstVisitAll,
} from '@angular/compiler';
import {
  isComponentClass,
  isSpec,
  literalText,
  memberName,
  nearestPackage,
  property,
  unwrap,
} from '../project.mjs';

/** The attributes that say whether a control is open, on or chosen. */
const STATE = new Set(['aria-expanded', 'aria-pressed', 'aria-selected', 'aria-checked']);

/** Elements that hold their state themselves. */
const NATIVE = new Set(['input', 'select', 'option', 'summary']);

/** The name of something that switches a state. */
const TOGGLE = /^toggle/i;

/** Every node of an ESTree subtree, `node` first. */
function* walk(node, keys) {
  yield node;
  for (const key of keys[node.type] ?? []) {
    for (const child of [node[key]].flat()) if (child) yield* walk(child, keys);
  }
}

/** The name in `this.<name>` (or `this.#name`), else undefined. */
function ownMember(node) {
  node = unwrap(node);
  if (node?.type !== 'MemberExpression' || node.object.type !== 'ThisExpression') return undefined;
  return node.property.type === 'PrivateIdentifier' ? `#${node.property.name}` : memberName(node);
}

/** The signal a `this.<name>.set(…)` / `.update(…)` call writes, and how, else undefined. */
function write(node) {
  if (node.type !== 'CallExpression') return undefined;
  const callee = unwrap(node.callee);
  if (callee.type !== 'MemberExpression') return undefined;
  const how = memberName(callee);
  const field = how === 'set' || how === 'update' ? ownMember(callee.object) : undefined;
  return field && node.arguments[0] ? { field, how, value: node.arguments[0] } : undefined;
}

/**
 * Whether a method's body flips a signal of its class: a write negating the value or choosing by
 * it (`open.set(!open())`, `open.update((o) => !o)`, `x.set(x() === key ? null : key)`), or one
 * beside both an `add(…)` and a `delete(…)`, a set of open keys.
 */
function flips(body, keys) {
  const nodes = [...walk(body, keys)];
  const calls = (name) =>
    nodes.some(
      (n) =>
        n.type === 'CallExpression' &&
        n.callee.type === 'MemberExpression' &&
        memberName(n.callee) === name,
    );
  return nodes.some((node) => {
    const written = write(node);
    if (!written) return false;
    if (calls('add') && calls('delete')) return true;
    const param = unwrap(written.value).params?.[0];
    const reads = (tree) =>
      [...walk(tree, keys)].some((n) =>
        written.how === 'set'
          ? n.type === 'CallExpression' && ownMember(n.callee) === written.field
          : param?.type === 'Identifier' && n.type === 'Identifier' && n.name === param.name,
      );
    return [...walk(written.value, keys)].some(
      (n) =>
        (n.type === 'UnaryExpression' && n.operator === '!' && reads(n.argument)) ||
        (n.type === 'ConditionalExpression' && reads(n.test)),
    );
  });
}

/** Whether a value closes what it is written to: false, null, undefined, '', 0 or an empty list. */
const isEmpty = (node) =>
  (node.type === 'Literal' && !node.value) ||
  (node.type === 'Identifier' && node.name === 'undefined') ||
  (node.type === 'ArrayExpression' && node.elements.length === 0);

/** The values a call hands over: its arguments, and the values of an object among them. */
const handedOver = (args) =>
  args.flatMap((arg) => {
    const value = unwrap(arg);
    if (value.type !== 'ObjectExpression') return [value];
    return value.properties.filter((p) => p.type === 'Property').map((p) => unwrap(p.value));
  });

/**
 * Whether a method's body switches state held elsewhere: it calls a `toggle…` of something it
 * holds (`store.toggleRow(…)`, `toggled.emit(…)`), or hands over a negated read
 * (`openChange.emit(!open())`) or one of a value and nothing by a read
 * (`setQuery({ wrap: wrap() ? null : 'on' })`).
 */
function switchesElsewhere(body, keys) {
  const reads = (tree) => [...walk(tree, keys)].some((n) => n.type === 'CallExpression');
  return [...walk(body, keys)].some((node) => {
    if (node.type !== 'CallExpression' || write(node)) return false;
    const callee = unwrap(node.callee);
    if (callee.type !== 'MemberExpression') return false;
    const name = memberName(callee);
    const held = unwrap(callee.object);
    if (held.type !== 'ThisExpression' && TOGGLE.test(name ?? '')) return true;
    if (name === 'emit' && TOGGLE.test(ownMember(held) ?? '')) return true;
    return handedOver(node.arguments.filter((a) => a.type !== 'SpreadElement')).some(
      (value) =>
        (value.type === 'UnaryExpression' && value.operator === '!' && reads(value.argument)) ||
        (value.type === 'ConditionalExpression' &&
          reads(value.test) &&
          isEmpty(unwrap(value.consequent)) !== isEmpty(unwrap(value.alternate))),
    );
  });
}

/**
 * The signals a method opens: written with a value that is not empty. None for an async method
 * (its signals say how far it is) and for one that reaches an outcome, which the outcome check
 * holds to a screenshot.
 */
function opens(fn, keys) {
  if (fn.async) return [];
  const nodes = [...walk(fn.body, keys)];
  const reaches = (n) =>
    n.type === 'CallExpression' &&
    n.callee.type === 'MemberExpression' &&
    memberName(n.callee) === 'reach';
  if (nodes.some(reaches)) return [];
  return nodes
    .map(write)
    .filter((w) => w?.how === 'set' && !isEmpty(unwrap(w.value)))
    .map((w) => w.field);
}

/** The name an expression reads off the component itself, else undefined. */
const ownRead = (ast) =>
  ast instanceof PropertyRead &&
  (ast.receiver instanceof ImplicitReceiver || ast.receiver instanceof ThisReceiver)
    ? ast.name
    : undefined;

/** Whether `test` holds for any node of an expression. */
function some(ast, test) {
  let found = false;
  class Visitor extends RecursiveAstVisitor {
    visit(node, context) {
      found ||= test(node);
      super.visit(node, context);
    }
  }
  // Visiting the wrapper would pass over the expression it holds.
  new Visitor().visit(ast instanceof ASTWithSource ? ast.ast : ast);
  return found;
}

/** Whether a template handler flips a signal, itself or through a method in `flipping`. */
function handlerFlips(handler, flipping) {
  return some(handler, (node) => {
    if (!(node instanceof Call)) return false;
    if (flipping.has(ownRead(node.receiver))) return true;
    if (!(node.receiver instanceof PropertyRead) || node.receiver.name !== 'set') return false;
    const field = ownRead(node.receiver.receiver);
    const reads = (n) => n instanceof Call && field !== undefined && ownRead(n.receiver) === field;
    return node.args.some((arg) =>
      some(
        arg,
        (n) =>
          (n instanceof PrefixNot && some(n.expression, reads)) ||
          (n instanceof Conditional && some(n.condition, reads)),
      ),
    );
  });
}

/** Whether an expression of a template is an empty value. */
const isEmptyAst = (ast) =>
  (ast instanceof LiteralPrimitive && !ast.value) ||
  (ast instanceof LiteralArray && ast.expressions.length === 0);

/** `switchesElsewhere`, for a template handler. */
function handlerSwitches(handler, switching) {
  const reads = (ast) => some(ast, (n) => n instanceof Call);
  return some(handler, (node) => {
    if (!(node instanceof Call)) return false;
    if (switching.has(ownRead(node.receiver))) return true;
    if (!(node.receiver instanceof PropertyRead)) return false;
    const { name, receiver } = node.receiver;
    const own = ownRead(node.receiver) !== undefined;
    if (!own && TOGGLE.test(name)) return true;
    if (name === 'emit' && TOGGLE.test(ownRead(receiver) ?? '')) return true;
    if (name === 'set' && ownRead(receiver) !== undefined) return false;
    return node.args
      .flatMap((arg) => (arg instanceof LiteralMap ? arg.values : [arg]))
      .some(
        (value) =>
          (value instanceof PrefixNot && reads(value.expression)) ||
          (value instanceof Conditional &&
            reads(value.condition) &&
            isEmptyAst(value.trueExp) !== isEmptyAst(value.falseExp)),
      );
  });
}

/** The signals a template handler opens, itself or through a method in `opening`. */
function handlerOpens(handler, opening) {
  const fields = [];
  some(handler, (node) => {
    if (!(node instanceof Call)) return false;
    fields.push(...(opening.get(ownRead(node.receiver)) ?? []));
    if (node.receiver instanceof PropertyRead && node.receiver.name === 'set') {
      const field = ownRead(node.receiver.receiver);
      if (field && node.args[0] && !isEmptyAst(node.args[0])) fields.push(field);
    }
    return false;
  });
  return fields;
}

/**
 * The start tags of the elements whose click changes what is open and that do not say so:
 * `{ span, messageId }`. `methods` holds the names of the class's methods that flip a signal
 * (`flipping`) or switch state elsewhere (`switching`), the signals the others open (`opening`), and
 * the signals each computed reads (`computed`).
 */
function silentControls(text, url, methods) {
  let nodes;
  try {
    nodes = parseTemplate(text, url, { preserveWhitespaces: true }).nodes;
  } catch {
    return []; // the build reports it
  }
  const found = [];
  const openers = [];
  const shown = new Set(); // the signals an `@if` or `@switch` decides by
  const said = new Set(); // the signals a state attribute is bound to
  const collect = (ast, into) =>
    ast &&
    some(ast, (n) => {
      const field = n instanceof Call ? ownRead(n.receiver) : undefined;
      if (field) for (const name of [field, ...(methods.computed.get(field) ?? [])]) into.add(name);
      return false;
    });
  const saying = []; // for each element around: does it carry a state attribute
  class Visitor extends TmplAstRecursiveVisitor {
    visitIfBlockBranch(branch) {
      collect(branch.expression, shown);
      super.visitIfBlockBranch(branch);
    }
    visitSwitchBlock(block) {
      collect(block.expression, shown);
      super.visitSwitchBlock(block);
    }
    visitElement(element) {
      const says = [...element.attributes, ...element.inputs].some((a) => STATE.has(a.name));
      for (const input of element.inputs) if (STATE.has(input.name)) collect(input.value, said);
      const click = element.outputs.find((output) => output.name === 'click');
      if (click && !NATIVE.has(element.name) && !says) {
        const span = element.startSourceSpan;
        if (handlerFlips(click.handler, methods.flipping))
          found.push({ span, messageId: 'silent' });
        else if (saying.includes(true)) {
          // A row that says it for its button, such as a `treeitem`.
        } else if (handlerSwitches(click.handler, methods.switching))
          found.push({ span, messageId: 'silent' });
        else openers.push({ span, fields: handlerOpens(click.handler, methods.opening) });
      }
      saying.push(says);
      super.visitElement(element);
      saying.pop();
    }
  }
  tmplAstVisitAll(new Visitor(), nodes);
  for (const { span, fields } of openers) {
    if (fields.some((field) => shown.has(field) && !said.has(field)))
      found.push({ span, messageId: 'opens' });
  }
  return found.sort((a, b) => a.span.start.offset - b.span.start.offset);
}

/**
 * A control that opens, closes or switches something says which it is (ticket qits-4751). The
 * screenshot check (`qits-angular screenshots --check --enforce-states`) reads the folds, tabs and
 * toggles of a page off `aria-expanded`, `aria-selected` and `aria-pressed` in its frozen HTML, so
 * a toggle without one is on no list and its open state may be on no screenshot. A screen reader
 * misses it too.
 *
 * Reported: an element without `aria-expanded`, `aria-pressed`, `aria-selected` and
 * `aria-checked` whose `(click)`, in the handler or in the method it calls:
 *
 * - flips a signal of the component: a write that negates the signal's own value or chooses by it,
 *   or a method that both adds to and deletes from a set and writes a signal;
 * - switches state held elsewhere (ticket qits-4848): a `toggle…` of something the component holds,
 *   or a call given a negated read. An element around it may say the state instead;
 * - only opens (ticket qits-4848): sets a signal that an `@if` or `@switch` of the template decides
 *   by, directly or through a `computed`. It passes when a state attribute anywhere in the template
 *   is bound to that signal, and when the method reaches an outcome: a button that is gone once
 *   its form is open can never say `true`, but its `stay()` outcome needs a screenshot. An async
 *   method is not read: its signals say how far it is.
 *
 * A component's own output is not a click: the element in its template is checked. Specs are not
 * read.
 */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'An element whose click opens or toggles something says its state: aria-expanded, aria-pressed, aria-selected or aria-checked.',
    },
    schema: [],
    messages: {
      silent:
        'This click toggles a state{{where}}, but the element does not say which it is in: bind [attr.aria-expanded] (it opens and closes something) or [attr.aria-pressed] (it switches something on).',
      opens:
        'This click opens something{{where}}, but no screenshot has to show it: bind [attr.aria-expanded] or [attr.aria-pressed], or, when the element is gone once it is open, declare a stay() outcome and reach it.',
    },
  },
  create(context) {
    const absolute = context.physicalFilename ?? context.filename;
    if (isSpec(absolute)) return {};
    const { sourceCode } = context;
    const root = nearestPackage(absolute)?.dir ?? context.cwd;

    const check = (node) => {
      if (!isComponentClass(node)) return;
      const decorator = node.decorators?.find((d) => {
        const callee = d.expression?.type === 'CallExpression' ? d.expression.callee : undefined;
        return (callee?.name ?? callee?.property?.name) === 'Component';
      });
      const meta = decorator?.expression.arguments[0];
      if (meta?.type !== 'ObjectExpression') return;

      const methods = {
        flipping: new Set(),
        switching: new Set(),
        opening: new Map(),
        computed: new Map(),
      };
      const keys = sourceCode.visitorKeys;
      for (const member of node.body.body) {
        const fn = member.value;
        if (member.computed || !fn) continue;
        const name = member.key.name;
        if (fn.type === 'CallExpression' && fn.callee.name === 'computed') {
          const reads = [...walk(fn, keys)].map((n) =>
            n.type === 'CallExpression' ? ownMember(n.callee) : undefined,
          );
          methods.computed.set(name, reads.filter(Boolean));
        }
        if (!fn.body || !/Function/.test(fn.type)) continue;
        if (flips(fn.body, keys)) methods.flipping.add(name);
        if (switchesElsewhere(fn.body, keys)) methods.switching.add(name);
        methods.opening.set(name, opens(fn, keys));
      }

      const inline = property(meta, 'template');
      const text = literalText(inline?.value);
      if (text !== undefined) {
        const literal = inline.value;
        const raw =
          literal.type === 'Literal' ? literal.raw.slice(1, -1) : literal.quasis[0].value.raw;
        const start = literal.range[0] + 1;
        for (const { span, messageId } of silentControls(text, absolute, methods)) {
          const loc =
            raw === text
              ? {
                  start: sourceCode.getLocFromIndex(start + span.start.offset),
                  end: sourceCode.getLocFromIndex(start + span.end.offset),
                }
              : undefined;
          context.report({ node: inline, loc, messageId, data: { where: '' } });
        }
      }

      const external = property(meta, 'templateUrl');
      const url = literalText(external?.value);
      if (url === undefined) return;
      const html = resolve(dirname(absolute), url);
      let content;
      try {
        content = readFileSync(html, 'utf8');
      } catch {
        return; // the build reports a missing template
      }
      const name = relative(root, html).split(sep).join('/');
      for (const { span, messageId } of silentControls(content, html, methods)) {
        const where = ` (${name}:${span.start.line + 1}:${span.start.col + 1})`;
        context.report({ node: external, messageId, data: { where } });
      }
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};

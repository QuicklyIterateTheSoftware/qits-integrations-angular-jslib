import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import {
  ASTWithSource,
  Call,
  Conditional,
  ImplicitReceiver,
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

/** The start tags of the elements whose click flips a signal and that carry no state attribute. */
function silentToggles(text, url, flipping) {
  let nodes;
  try {
    nodes = parseTemplate(text, url, { preserveWhitespaces: true }).nodes;
  } catch {
    return []; // the build reports it
  }
  const found = [];
  class Visitor extends TmplAstRecursiveVisitor {
    visitElement(element) {
      const click = element.outputs.find((output) => output.name === 'click');
      if (
        click &&
        !NATIVE.has(element.name) &&
        ![...element.attributes, ...element.inputs].some((a) => STATE.has(a.name)) &&
        handlerFlips(click.handler, flipping)
      )
        found.push(element.startSourceSpan);
      super.visitElement(element);
    }
  }
  tmplAstVisitAll(new Visitor(), nodes);
  return found;
}

/**
 * A control that opens, closes or switches something says which it is (ticket qits-4751). The
 * screenshot check (`qits-angular screenshots --check --enforce-states`) reads the folds, tabs and
 * toggles of a page off `aria-expanded`, `aria-selected` and `aria-pressed` in its frozen HTML, so
 * a toggle without one is on no list and its open state may be on no screenshot. A screen reader
 * misses it too.
 *
 * Reported: an element whose `(click)` flips a signal of the component and that has none of
 * `aria-expanded`, `aria-pressed`, `aria-selected` and `aria-checked`. A flip is a write that
 * negates the signal's own value or chooses by it, in the handler or in the method it calls, or a
 * method that both adds to and deletes from a set and writes a signal. A button that only opens
 * (`editing.set(true)`) is not a toggle; neither is one that flips state held elsewhere (a store,
 * the URL). Specs are not read.
 */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'An element whose click flips a signal says its state: aria-expanded, aria-pressed, aria-selected or aria-checked.',
    },
    schema: [],
    messages: {
      silent:
        'This click toggles a state{{where}}, but the element does not say which it is in: bind [attr.aria-expanded] (it opens and closes something) or [attr.aria-pressed] (it switches something on).',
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

      const flipping = new Set();
      for (const member of node.body.body) {
        const fn = member.value;
        if (member.computed || !fn?.body || !/Function/.test(fn.type)) continue;
        if (flips(fn.body, sourceCode.visitorKeys)) flipping.add(member.key.name);
      }

      const inline = property(meta, 'template');
      const text = literalText(inline?.value);
      if (text !== undefined) {
        const literal = inline.value;
        const raw =
          literal.type === 'Literal' ? literal.raw.slice(1, -1) : literal.quasis[0].value.raw;
        const start = literal.range[0] + 1;
        for (const span of silentToggles(text, absolute, flipping)) {
          const loc =
            raw === text
              ? {
                  start: sourceCode.getLocFromIndex(start + span.start.offset),
                  end: sourceCode.getLocFromIndex(start + span.end.offset),
                }
              : undefined;
          context.report({ node: inline, loc, messageId: 'silent', data: { where: '' } });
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
      for (const span of silentToggles(content, html, flipping)) {
        const where = ` (${name}:${span.start.line + 1}:${span.start.col + 1})`;
        context.report({ node: external, messageId: 'silent', data: { where } });
      }
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};

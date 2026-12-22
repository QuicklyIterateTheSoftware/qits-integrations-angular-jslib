// node --test: qits/toggle-has-state.
import { after, describe, it } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import qits from '../index.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const app = mkdtempSync(join(tmpdir(), 'toggle-has-state-'));
after(() => rmSync(app, { recursive: true, force: true }));
writeFileSync(join(app, 'package.json'), '{"name":"qits-demo-app"}');
writeFileSync(join(app, 'panel.html'), '<p>x</p>\n<button (click)="toggle()">More</button>');
const filename = join(app, 'panel.ts');

const code = (template, body = '') =>
  `@Component({ template: \`${template}\` })\nexport class Panel {\n  open = signal(false);\n  ${body}\n}`;
const TOGGLE = 'toggle() { this.open.set(!this.open()); }';
const at = (line, column) => [{ messageId: 'silent', line, column }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run(
  'toggle-has-state',
  qits.rules['toggle-has-state'],
  {
    valid: [
      // Says its state.
      code('<button [attr.aria-expanded]="open()" (click)="open.set(!open())">More</button>'),
      code('<button [attr.aria-pressed]="open()" (click)="toggle()">Wrap</button>', TOGGLE),
      code('<button [aria-expanded]="open()" (click)="toggle()">More</button>', TOGGLE),
      // Only opens, or only closes.
      code('<button (click)="open.set(true)">Edit</button>'),
      code('<button (click)="show()">Edit</button>', 'show() { this.open.set(true); }'),
      // Negates another value than the one it writes.
      code('<button (click)="open.set(!busy())">Run</button>'),
      code('<button (click)="run()">Run</button>', 'run() { this.open.set(!this.busy()); }'),
      // The native controls hold their state, and a component's output is its own business.
      code('<input type="checkbox" (click)="toggle()" />', TOGGLE),
      code('<ui-card (toggled)="toggle()" />', TOGGLE),
      // Not a component; a spec.
      { code: `export class Panel { ${TOGGLE} }` },
      {
        filename: join(app, 'panel.spec.ts'),
        code: code('<button (click)="open.set(!open())">More</button>'),
      },
    ].map((c) => (typeof c === 'string' ? { filename, code: c } : { filename, ...c })),
    invalid: [
      { code: code('<button (click)="open.set(!open())">More</button>'), errors: at(1, 25) },
      { code: code('<button (click)="toggle()">More</button>', TOGGLE), errors: at(1, 25) },
      {
        code: code('<a (click)="toggle()">More</a>', 'toggle() { this.open.update((o) => !o); }'),
        errors: at(1, 25),
      },
      // One of a list, closed by a second press.
      {
        code: code('<b (click)="open.set(open() === row ? null : row)">More</b>'),
        errors: at(1, 25),
      },
      {
        code: code(
          '@if (rows()) {\n<button (click)="pick(row)">More</button>\n}',
          'pick(row) { this.open.set(this.open() === row ? null : row); }',
        ),
        errors: at(2, 1),
      },
      // A set of open keys.
      {
        code: code(
          '<button (click)="fold(key)">More</button>',
          'fold(key) { const next = new Set(this.open()); if (!next.delete(key)) next.add(key); this.open.set(next); }',
        ),
        errors: at(1, 25),
      },
      // A template file: reported on templateUrl, with the place.
      {
        code: `@Component({ templateUrl: './panel.html' })\nexport class Panel { open = signal(false); ${TOGGLE} }`,
        errors: [
          {
            message:
              /^This click toggles a state \(panel\.html:2:1\), but the element does not say which/,
          },
        ],
      },
    ].map((c) => ({ filename, ...c })),
  },
);

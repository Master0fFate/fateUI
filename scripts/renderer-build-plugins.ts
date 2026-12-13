import type { Plugin } from 'vite';
import path from 'node:path';
import { ImportType, initSync, parse } from 'es-module-lexer';
import ts from 'typescript';

const monacoWorkerService = '/monaco-editor/esm/vs/editor/browser/services/editorWorkerService.js';
const fallbackWorkerUrl = "new URL('../../common/services/editorWebWorkerMain.js', import.meta.url)";

/** Vite's generic new-URL asset handling copies this module without its imports. */
export function bundleMonacoFallbackWorker(): Plugin {
  return {
    name: 'fate-bundle-monaco-fallback-worker',
    enforce: 'pre',
    apply: 'build',
    transform(code, id) {
      if (!id.split('?')[0]!.replaceAll('\\', '/').endsWith(monacoWorkerService)) return;
      if (code.split(fallbackWorkerUrl).length !== 2) {
        this.error('Monaco fallback worker entry changed; review its explicit worker bundling before building.');
      }
      return {
        code: "import __fateFallbackWorkerUrl from '../../common/services/editorWebWorkerMain.js?worker&url';\n"
          + code.replace(fallbackWorkerUrl, 'new URL(__fateFallbackWorkerUrl, import.meta.url)'),
        map: null,
      };
    },
  };
}

export interface MissingEmittedModule {
  importer: string;
  specifier: string;
  target: string;
}

// Match only Vite's unescaped, same-directory worker names. The lexer has
// already identified a real import.meta token outside strings and comments.
const bundledWorker = /\bnew URL\((['"`])([\w.-]+\.m?js)\1,$/u;

function moduleReferences(code: string, importer: string) {
  const refs: { specifier: string; asset?: true }[] = [];
  const [imports] = parse(code, importer);
  for (const entry of imports) {
    if (entry.t !== ImportType.ImportMeta) {
      if (entry.n) refs.push({ specifier: entry.n });
      continue;
    }
    if (!code.startsWith('.url', entry.e)) continue;
    const prefix = code.slice(Math.max(0, entry.s - 256), entry.s);
    // Preload calls commonly pass an array, function call or identifier.
    // None can be a literal first argument to new URL().
    if (/[\w)\]],$/u.test(prefix)) continue;
    const worker = bundledWorker.exec(prefix);
    if (!worker || !code.startsWith('.url)', entry.e)) return undefined;
    refs.push({ specifier: worker[2]!, asset: true });
  }
  return refs;
}

/** Inspect emitted code as data; never evaluate renderer or worker modules. */
export function findMissingEmittedModules(files: ReadonlyMap<string, string>): MissingEmittedModule[] {
  initSync();
  const missing: MissingEmittedModule[] = [];
  const literal = (node: ts.Node | undefined): string | undefined => node
    && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;

  for (const [importer, code] of files) {
    if (!/\.m?js$/u.test(importer)) continue;
    const check = (specifier: string | undefined, assetUrl = false): void => {
      if (!specifier || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(specifier)) return;
      if (!assetUrl && !specifier.startsWith('.')) return;
      if (assetUrl && !/\.m?js(?:[?#]|$)/u.test(specifier)) return;
      const pathname = specifier.split(/[?#]/u)[0]!;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(importer), pathname));
      if (!files.has(target)) missing.push({ importer, specifier, target });
    };
    const refs = moduleReferences(code, importer);
    if (refs) {
      for (const ref of refs) check(ref.specifier, ref.asset);
      continue;
    }

    // Unusual URL syntax (comments, escaping or query strings) gets the
    // full parser. Avoid allocating an AST for every multi-megabyte worker.
    const source = ts.createSourceFile(importer, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        check(literal(node.moduleSpecifier));
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        check(literal(node.arguments[0]));
      } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL'
        && node.arguments?.[1]?.getText(source) === 'import.meta.url') {
        check(literal(node.arguments[0]), true);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return missing;
}

/** Fail the renderer build when copied worker assets retain unbundled imports. */
export function verifyEmittedRendererModules(): Plugin {
  return {
    name: 'fate-verify-emitted-renderer-modules',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = new Map(Object.entries(bundle).map(([name, file]) => [
          name,
          file.type === 'chunk' ? file.code : typeof file.source === 'string' ? file.source
            : /\.m?js$/u.test(name) ? new TextDecoder().decode(file.source) : '',
        ]));
        const missing = findMissingEmittedModules(files);
        if (missing.length) {
          this.error(`Renderer output contains unresolved local modules:\n${missing.map(({ importer, specifier }) => `${importer} -> ${specifier}`).join('\n')}`);
        }
      },
    },
  };
}


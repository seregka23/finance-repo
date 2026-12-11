import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Node, Project } from 'ts-morph';

const root = fileURLToPath(new URL('../', import.meta.url));
const usage = 'npm run context:files -- <repo-relative file> [dependencies|dependents] [depth=1] [limit=20]';

function relative(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function isProjectFile(file) {
  const name = relative(file);
  return /^(frontend|backend)\/src\//.test(name) && !name.includes('/node_modules/');
}

function literalValue(node) {
  if (node && (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node))) {
    return node.getLiteralValue();
  }
  return undefined;
}

function angularResources(source, addEdge, warnings) {
  const componentNames = new Set();
  const namespaces = new Set();
  for (const declaration of source.getImportDeclarations()) {
    if (declaration.getModuleSpecifierValue() !== '@angular/core') continue;
    const namespace = declaration.getNamespaceImport();
    if (namespace) namespaces.add(namespace.getText());
    for (const named of declaration.getNamedImports()) {
      if (named.getName() === 'Component') {
        componentNames.add(named.getAliasNode()?.getText() ?? named.getName());
      }
    }
  }

  for (const declaration of source.getClasses()) {
    for (const decorator of declaration.getDecorators()) {
      const call = decorator.getCallExpression();
      if (!call) continue;
      const expression = call.getExpression();
      const isComponent = componentNames.has(expression.getText()) || (
        Node.isPropertyAccessExpression(expression) &&
        expression.getName() === 'Component' &&
        namespaces.has(expression.getExpression().getText())
      );
      if (!isComponent) continue;
      const metadata = call.getArguments()[0];
      if (!metadata || !Node.isObjectLiteralExpression(metadata)) {
        warnings.push(`${relative(source.getFilePath())}: Component metadata is not an object literal`);
        continue;
      }
      for (const property of metadata.getProperties()) {
        if (Node.isSpreadAssignment(property)) {
          warnings.push(`${relative(source.getFilePath())}: spread Component metadata is not evaluated`);
          continue;
        }
        if (!Node.isPropertyAssignment(property)) continue;
        const name = property.getName();
        if (!['templateUrl', 'styleUrl', 'styleUrls'].includes(name)) continue;
        const initializer = property.getInitializer();
        let values = [initializer];
        if (name === 'styleUrls' && initializer && Node.isArrayLiteralExpression(initializer)) {
          values = initializer.getElements();
        }
        for (const value of values) {
          const resource = literalValue(value);
          if (resource === undefined) {
            warnings.push(`${relative(source.getFilePath())}: ${name} is not a string literal`);
            continue;
          }
          const target = path.resolve(path.dirname(source.getFilePath()), resource);
          if (!isProjectFile(target) || !existsSync(target)) {
            warnings.push(`${relative(source.getFilePath())}: resource unavailable: ${resource}`);
            continue;
          }
          addEdge(source.getFilePath(), target, name === 'templateUrl' ? 'template' : 'style');
        }
      }
    }
  }
}

function buildGraph() {
  const links = new Map();
  const warnings = [];
  function addNode(file) {
    const name = relative(file);
    if (!links.has(name)) links.set(name, new Map());
    return name;
  }
  function addEdge(from, to, kind) {
    const source = addNode(from);
    const target = addNode(to);
    links.get(source).set(`${kind}:${target}`, { file: target, kind });
  }

  for (const config of ['frontend/tsconfig.app.json', 'frontend/tsconfig.spec.json', 'backend/tsconfig.json']) {
    const project = new Project({ tsConfigFilePath: path.join(root, config) });
    for (const source of project.getSourceFiles()) {
      if (!isProjectFile(source.getFilePath())) continue;
      addNode(source.getFilePath());
      for (const dependency of source.getReferencedSourceFiles()) {
        if (isProjectFile(dependency.getFilePath())) {
          addEdge(source.getFilePath(), dependency.getFilePath(), 'import');
        }
      }
      // Unresolved local imports must remain visible when dependencies or generated files are missing.
      for (const declaration of [
        ...source.getImportDeclarations(),
        ...source.getExportDeclarations(),
      ]) {
        const specifier = declaration.getModuleSpecifierValue();
        if (specifier?.startsWith('.') && !declaration.getModuleSpecifierSourceFile()) {
          warnings.push(`${relative(source.getFilePath())}: unresolved import ${specifier}`);
        }
      }
      angularResources(source, addEdge, warnings);
    }
  }
  return { links, warnings: [...new Set(warnings)].sort() };
}

function query(links, entry, direction, depth, limit) {
  let adjacency = links;
  if (direction === 'dependents') {
    adjacency = new Map([...links.keys()].map((file) => [file, new Map()]));
    for (const [source, edges] of links) {
      for (const edge of edges.values()) {
        adjacency.get(edge.file).set(`${edge.kind}:${source}`, { file: source, kind: edge.kind });
      }
    }
  }
  const visited = new Set([entry]);
  const queue = [{ file: entry, distance: 0 }];
  const files = [];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current.distance >= depth) continue;
    const edges = [...adjacency.get(current.file).values()]
      .sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind));
    for (const edge of edges) {
      if (visited.has(edge.file)) continue;
      if (files.length === limit) return { files, truncated: true };
      visited.add(edge.file);
      const result = { ...edge, via: current.file, distance: current.distance + 1 };
      files.push(result);
      queue.push(result);
    }
  }
  return { files, truncated: false };
}

try {
  const args = process.argv.slice(2);
  const [file, direction = 'dependencies', depthText = '1', limitText = '20'] = args;
  if (file === '--help') {
    console.log(usage);
  } else {
    const depth = Number(depthText);
    const limit = Number(limitText);
    if (!file || args.length > 4 || !['dependencies', 'dependents'].includes(direction) ||
        !Number.isSafeInteger(depth) || depth < 0 || !Number.isSafeInteger(limit) || limit < 1) {
      throw new Error(usage);
    }
    const entry = relative(path.resolve(root, file));
    if (!isProjectFile(path.resolve(root, file)) || !existsSync(path.resolve(root, file))) {
      throw new Error(`Expected an existing file under frontend/src or backend/src: ${file}`);
    }
    const { links, warnings } = buildGraph();
    if (!links.has(entry)) throw new Error(`File is not indexed: ${entry}`);
    console.log(JSON.stringify({ entry, direction, depth, limit,
      ...query(links, entry, direction, depth, limit), warnings }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

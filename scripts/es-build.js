/*eslint no-undef: "off"*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const walk = (dir) => {
  let results = [];
  const list = fs.readdirSync(dir);
  list.forEach((file) => {
    file = path.join(dir, file);
    const stat = fs.statSync(file);
    if (stat && stat.isDirectory()) {
      results = results.concat(walk(file));
    } else {
      results.push(file);
    }
  });
  return results;
};

const files = walk('./es'); // Adjust the path if needed

files.forEach((file) => {
  if (file.endsWith('.js')) {
    let content = fs.readFileSync(file, 'utf-8');
    content = content.replace(/from '(.+?)'/g, (match, p1) => {
      // If it's an absolute path, a module or URL, or it already has an extension, don't change it
      if (
        !p1.startsWith('.') ||
        p1.endsWith('.js') ||
        p1.endsWith('.json') ||
        p1.endsWith('.mjs') ||
        p1.endsWith('.cjs')
      ) {
        return match;
      }
      // If it's referencing a directory (implying index.js inside that directory)
      if (
        fs.existsSync(path.join(path.dirname(file), p1)) &&
        fs.statSync(path.join(path.dirname(file), p1)).isDirectory()
      ) {
        return `from '${p1}/index.js'`;
      }
      // Otherwise, append .js
      return `from '${p1}.js'`;
    });
    // Node ESM (20.19+ / 22+) requires import attributes for JSON modules.
    // tsc --module ES2015 emits bare JSON imports; add the attribute here.
    content = content.replace(
      /from ('[^']+\.json')(?! with \{)/g,
      "from $1 with { type: 'json' }",
    );
    fs.writeFileSync(file, content);
  }
});

// Write the package.json file in the es directory
fs.writeFileSync(
  './es/package.json',
  JSON.stringify({ type: 'module' }, null, 2),
);

// Smoke-test: the published `import` entry must load under Node ESM.
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    "import('./es/index.js').then((m) => { if (!m.PDFDocument) throw new Error('PDFDocument missing'); })",
  ],
  { stdio: 'inherit' },
);

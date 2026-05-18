'use strict';

const esbuild = require('esbuild');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// copyVendorAssets pulls Font Awesome's stylesheet + webfonts out of
// node_modules into /static/ so HTML templates can load them via a plain
// <link>. esbuild's CSS bundler does not actually inline @import statements
// that resolve to node_modules — it just rewrites the path, leaving the
// browser to fetch from a directory that doesn't exist. Linking the vendor
// CSS directly is the cheapest reliable workaround and matches the pre-8d7f07d
// project layout where `fontawesome.min.css` was served from /static/css/.
function copyVendorAssets() {
  const faRoot = path.join('node_modules', '@fortawesome', 'fontawesome-free');
  const faCssSrc = path.join(faRoot, 'css', 'all.min.css');
  const faCssDst = path.join('static', 'css', 'fontawesome.min.css');
  if (fs.existsSync(faCssSrc)) {
    fs.copyFileSync(faCssSrc, faCssDst);
  }

  const webfontsSrc = path.join(faRoot, 'webfonts');
  const webfontsDst = path.join('static', 'webfonts');
  if (fs.existsSync(webfontsSrc)) {
    if (!fs.existsSync(webfontsDst)) fs.mkdirSync(webfontsDst, { recursive: true });
    for (const f of fs.readdirSync(webfontsSrc)) {
      if (f === 'README.txt') continue;
      fs.copyFileSync(path.join(webfontsSrc, f), path.join(webfontsDst, f));
    }
  }
}

function syncAndMinifyLocales() {
  const localesDir = './static/locales';
  const sourceFile = 'en.json';
  const sourcePath = path.join(localesDir, sourceFile);
  
  if (!fs.existsSync(sourcePath)) return;
  let sourceData = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));

  // Sort en.json itself first
  const sortedSource = {};
  Object.keys(sourceData).sort().forEach(k => { sortedSource[k] = sourceData[k]; });
  if (JSON.stringify(sourceData) !== JSON.stringify(sortedSource)) {
    fs.writeFileSync(sourcePath, JSON.stringify(sortedSource, null, 4), 'utf8');
    sourceData = sortedSource;
    console.log(`  sync  ${sourceFile}: sorted keys A-Z`);
  }

  const files = fs.readdirSync(localesDir);
  for (const file of files) {
    if (file.endsWith('.json') && !file.endsWith('.min.json')) {
      const filePath = path.join(localesDir, file);
      let content = JSON.parse(fs.readFileSync(filePath, 'utf8'));

      // Sync if not the source file
      if (file !== sourceFile) {
        let addedKeys = [];
        let removedKeys = [];
        
        const syncObjects = (src, tgt, prefix = '') => {
          const res = {};
          
          // Add/Update keys from source
          Object.keys(src).forEach(k => {
            const fullKey = prefix ? `${prefix}.${k}` : k;
            if (tgt[k] === undefined) {
              res[k] = src[k];
              addedKeys.push(fullKey);
            } else if (typeof src[k] === 'object' && src[k] !== null && !Array.isArray(src[k])) {
              res[k] = syncObjects(src[k], tgt[k] || {}, fullKey);
            } else {
              res[k] = tgt[k];
            }
          });

          // Check for keys to remove (present in tgt but not in src)
          Object.keys(tgt).forEach(k => {
            const fullKey = prefix ? `${prefix}.${k}` : k;
            if (src[k] === undefined) {
              removedKeys.push(fullKey);
            }
          });

          return res;
        };

        const syncedContent = syncObjects(sourceData, content);
        if (addedKeys.length > 0 || removedKeys.length > 0) {
          if (addedKeys.length > 0) console.log(`  sync  ${file}: added ${addedKeys.length} keys (${addedKeys.slice(0, 5).join(', ')}${addedKeys.length > 5 ? '...' : ''})`);
          if (removedKeys.length > 0) console.log(`  sync  ${file}: removed ${removedKeys.length} keys (${removedKeys.slice(0, 5).join(', ')}${removedKeys.length > 5 ? '...' : ''})`);
          
          // Sort keys
          const sorted = {};
          Object.keys(syncedContent).sort().forEach(k => { sorted[k] = syncedContent[k]; });
          content = sorted;
          fs.writeFileSync(filePath, JSON.stringify(content, null, 4), 'utf8');
        }
      }

      // Minify
      const minPath = path.join(localesDir, file.replace('.json', '.min.json'));
      fs.writeFileSync(minPath, JSON.stringify(content));
    }
  }
}

async function main() {
  const errors = [];

  function wrap(name, fn) {
    return fn().then(() => {
      console.log(`  ok  ${name}`);
    }).catch(err => {
      console.error(`  FAIL  ${name}: ${err.message}`);
      errors.push(name);
    });
  }

  function buildTailwind() {
    return new Promise((resolve, reject) => {
      execFile('npx', ['@tailwindcss/cli', '-i', 'static/css/input.css', '-o', 'static/css/tailwind.css', '--minify'],
        { stdio: 'inherit', shell: process.platform === 'win32' },
        (err) => err ? reject(err) : resolve()
      );
    });
  }

  // JS files
  const jsBuilds = [
    { in: 'static/js/common.js',  out: 'static/js/common.min.js',  bundle: true },
    { in: 'static/js/script.js',  out: 'static/js/script.min.js',  bundle: true },
  ];

  // CSS files
  const cssBuilds = [
    { in: 'static/css/style.css',   out: 'static/css/style.min.css',   bundle: true  },
  ];

  // Theme files — discover at runtime, skip already-minified
  const themesDir = 'static/themes';
  let themeBuilds = [];
  try {
    themeBuilds = fs.readdirSync(themesDir)
      .filter(f => f.endsWith('.css') && !f.endsWith('.min.css'))
      .map(f => ({
        in:  path.join(themesDir, f),
        out: path.join(themesDir, f.replace(/\.css$/, '.min.css')),
        bundle: false,
      }));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    console.warn(`  warn  ${themesDir} not found, skipping themes`);
  }

  const allBuilds = [...jsBuilds, ...cssBuilds, ...themeBuilds];

  const tasks = [
    wrap('tailwind', buildTailwind),
    wrap('locales', () => Promise.resolve(syncAndMinifyLocales())),
    wrap('vendor-assets', () => Promise.resolve(copyVendorAssets())),
    ...allBuilds.map(({ in: entryPoint, out: outfile, bundle }) =>
      wrap(outfile, () => esbuild.build({
        entryPoints: [entryPoint],
        outfile,
        minify: true,
        bundle: !!bundle,
        // `/static/*` are absolute paths the Go server resolves at runtime;
        // tell esbuild to leave them alone instead of trying to inline them
        // (which fails for nunito.css's url(/static/fonts/...) refs and
        // silently aborts the whole CSS bundle).
        external: bundle ? ['/static/*'] : [],
        loader: {
          '.woff': 'file',
          '.woff2': 'file',
          '.ttf': 'file',
          '.eot': 'file',
          '.svg': 'file',
        },
        assetNames: '../webfonts/[name]',
        logLevel: 'info',
      }))
    ),
  ];

  await Promise.all(tasks);

  if (errors.length > 0) {
    console.error(`\nBuild failed for: ${errors.join(', ')}`);
    process.exit(1);
  }

  console.log('\nBuild complete.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

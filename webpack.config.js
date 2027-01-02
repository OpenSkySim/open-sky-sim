const webpack = require('webpack');
const { AngularWebpackPlugin } = require('@ngtools/webpack');
const CopyPlugin = require('copy-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const fs = require('fs');
const path = require('path');
const { ThirdPartyLicencesPlugin } = require('./scripts/third-party-licences');

/**
 * A terrain tree folded into tile bundles (tools/bundle_tiles.ts) cannot be
 * served as it is: the game fetches each tile by its own URL. Refuse it rather
 * than ship a tree that loads as sea. A packed copy is always plain files.
 */
function unbundledTerrainDir(dir) {
    if (fs.existsSync(dir)) {
        for (const z of fs.readdirSync(dir)) {
            const level = path.join(dir, z);
            if (/^\d+$/.test(z) && fs.statSync(level).isDirectory()
                && fs.readdirSync(level).some(n => n.endsWith('.tbz'))) {
                throw new Error(`${dir} holds tile bundles (.tbz); ship a packed copy instead: `
                    + 'node tools/pack_terrain_br.mjs --out DIR, then TERRAIN_DIR=DIR');
            }
        }
    }
    return dir;
}

// Angular's npm packages ship partially compiled; the linker finishes them at
// build time so the bundle needs no runtime JIT compiler.
const angularLinker = require('@angular/compiler-cli/linker/babel');

const modPrefixes = fs.readdirSync('assets')
    .filter(f => f.endsWith('.aircraft.json'))
    .map(f => f.slice(0, -'.aircraft.json'.length));

function isModAsset(resourcePath) {
    const base = path.basename(resourcePath);
    return modPrefixes.some(p =>
        base === `${p}.aircraft.json` || base.startsWith(`${p}_`));
}

/**
 * The baked terrain tree is a build product, not a tracked asset.
 *
 * In development it is served straight from the repo by tools/modserver.ts, so
 * a build does not spend time copying ~82 MB it did not change. A production
 * build does copy it, because dist/ has to be deployable on its own — anything
 * serving dist/ with a plain static server would otherwise 404 the manifest.
 */
module.exports = (_env, argv) => ({
    // ui.css is the page's Material theme and Tailwind utilities,
    // extracted next to the bundle as bundle.css.
    // title.js is the title scene on its own: small, so it shows while bundle.js still loads.
    entry: {
        bundle: ['./src/script/index.ts', './src/ui.css'],
        title: './src/script/osd/titleMain.ts',
    },
    devtool: argv && argv.mode === 'production' ? false : 'inline-source-map',
    output: {
        path: __dirname + '/dist',
        filename: '[name].js',
        chunkFilename: '[id].bundle.js',
    },
    module: {
        rules: [
            {
                // Every .ts file goes through the Angular compiler, not only the
                // settings dialog: it owns the whole TypeScript program, and for
                // plain modules its output is ordinary tsc output.
                test: /\.ts$/,
                loader: '@ngtools/webpack',
                exclude: /node_modules/,
            },
            {
                test: /\.[cm]?js$/,
                include: /node_modules[\\/]@angular[\\/]/,
                use: {
                    loader: 'babel-loader',
                    options: {
                        babelrc: false,
                        configFile: false,
                        compact: false,
                        cacheDirectory: true,
                        plugins: [angularLinker.default ?? angularLinker],
                    },
                },
            },
            {
                test: /\.css$/,
                use: [
                    MiniCssExtractPlugin.loader,
                    'css-loader',
                    {
                        loader: 'postcss-loader',
                        options: { postcssOptions: { plugins: ['@tailwindcss/postcss'] } },
                    },
                ],
            },
        ],
    },
    resolve: {
        extensions: ['.ts', '.js'],
    },
    // tsconfig includes all of src/, so the Angular compiler notices every
    // module nothing imports yet (debug helpers).
    ignoreWarnings: [/is part of the TypeScript compilation but it's unused/],
    plugins: [
        new AngularWebpackPlugin({
            tsconfig: path.resolve(__dirname, 'tsconfig.json'),
            jitMode: false,
        }),
        new MiniCssExtractPlugin({ filename: 'bundle.css' }),
        // Licence texts of every bundled npm package, for the About tab.
        new ThirdPartyLicencesPlugin(),
        // TERRAIN_URL=https://host/v1/manifest.json points the game at terrain
        // hosted elsewhere; see doc/terrain-hosting.md. Unset keeps assets/terrain.
        // DEFAULT_SETTINGS is settings JSON used until the player saves their own.
        new webpack.DefinePlugin({
            __TERRAIN_URL__: JSON.stringify(process.env.TERRAIN_URL || ''),
            __DEFAULT_SETTINGS__: JSON.stringify(process.env.DEFAULT_SETTINGS || ''),
        }),
        new CopyPlugin({
            patterns: [
                {
                    from: 'src/index.html',
                    to: 'index.html',
                    transform(content) {
                        const v = Date.now();
                        return content.toString()
                            .replace('src="./bundle.js"', `src="./bundle.js?v=${v}"`)
                            .replace('src="./title.js"', `src="./title.js?v=${v}"`)
                            .replace('href="./bundle.css"', `href="./bundle.css?v=${v}"`);
                    },
                },
                { from: 'src/manifest.webmanifest', to: 'manifest.webmanifest' },
                {
                    from: 'assets/*',
                    to: 'assets/[name][ext]',
                    filter: (resourcePath) => !isModAsset(resourcePath),
                },
                // Development serves assets/terrain from the repo; only a
                // production build copies it into dist/ (see the note above).
                // The planet's colour map from orbit, tiled (tools/prep_earth_tiles.py).
                { from: 'assets/earth', to: 'assets/earth', noErrorOnMissing: true },
                // Aircraft packs that ship with the game (src/script/state/builtinPacks.ts).
                { from: 'assets/packs', to: 'assets/packs', noErrorOnMissing: true },
                // Pylon stores (weapons/stores.ts).
                { from: 'assets/stores', to: 'assets/stores', noErrorOnMissing: true },
                // TERRAIN_DIR ships another tree under the same URL, e.g. one
                // area cut out by tools/extract_area_tree.py.
                ...(argv && argv.mode === 'production' && !process.env.TERRAIN_URL
                    ? [{ from: unbundledTerrainDir(process.env.TERRAIN_DIR || 'assets/terrain'), to: 'assets/terrain', noErrorOnMissing: true }]
                    : []),
            ]
        })
    ]
});

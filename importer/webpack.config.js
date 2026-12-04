// The terrain importer's frontend (importer/src) into importer/dist, which
// tools/importer_server.ts serves to the Tauri window. Same Angular + Tailwind
// setup as the game's webpack.config.js, without the game's assets.
const path = require('path');
const { AngularWebpackPlugin } = require('@ngtools/webpack');
const CopyPlugin = require('copy-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const angularLinker = require('@angular/compiler-cli/linker/babel');

module.exports = (_env, argv) => ({
    context: __dirname,
    entry: ['./src/main.ts', './src/importer.css'],
    devtool: argv && argv.mode === 'production' ? false : 'inline-source-map',
    output: {
        path: path.join(__dirname, 'dist'),
        filename: 'importer.js',
        clean: true,
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: '@ngtools/webpack', exclude: /node_modules/ },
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
                    { loader: 'postcss-loader', options: { postcssOptions: { plugins: ['@tailwindcss/postcss'] } } },
                ],
            },
        ],
    },
    resolve: { extensions: ['.ts', '.js'] },
    plugins: [
        new AngularWebpackPlugin({ tsconfig: path.join(__dirname, 'tsconfig.json'), jitMode: false }),
        new MiniCssExtractPlugin({ filename: 'importer.css' }),
        new CopyPlugin({ patterns: [{ from: 'src/index.html', to: 'index.html' }] }),
    ],
});

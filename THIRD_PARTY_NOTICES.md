# Third-party notices

## pdf.js

- Version: 5.4.624 (`pdfjs-dist`)
- Project: https://github.com/mozilla/pdf.js
- License: Apache License 2.0, full text in [`sidecars/reader/vendor/pdfjs/LICENSE`](sidecars/reader/vendor/pdfjs/LICENSE)
- Location in this repository: `sidecars/reader/vendor/pdfjs/`

Only the browser build, viewer components, cmaps, standard fonts, wasm decoders and ICC profiles are vendored, unmodified. The MIT license in the repository root covers the plugin's own code and does not apply to these files.

## KaTeX

The reader bundles KaTeX 0.16.21 JavaScript, CSS and WOFF2 fonts from the [KaTeX project](https://github.com/KaTeX/KaTeX) for offline formula rendering. See the [bundled MIT license](sidecars/reader/vendor/katex/LICENSE).

## LobeHub Icons (`@lobehub/icons-static-svg`)

Brand SVG icons (`claude-color`, `antigravity-color`, `gemini-color`, `openai`, `deepseek-color`) embedded in `sidecars/reader/modules/agent-beacon.js` are sourced from [@lobehub/icons-static-svg 1.107.0](https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.107.0) under the MIT License (Copyright (c) 2023 LobeHub). All trademarks and brand marks belong to their respective owners.

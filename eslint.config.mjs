// ESLint für Votura (Flat Config).
//
// Startstand: die empfohlenen Regeln von ESLint, typescript-eslint und
// react-hooks. Regeln, die der vorhandene Code heute noch an vielen Stellen
// verletzt, stehen unten bewusst auf „warn“ — sie werden schrittweise
// abgebaut und dann auf „error“ gehoben. `npm run lint` lässt keine neuen
// Fehler durch, und `--max-warnings` verhindert, dass Warnungen zunehmen.

import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      'out/**',
      'dist/**',
      'release/**',
      'release-saal/**',
      'release-pi/**',
      'node_modules/**',
      'resources/**',
      'docs/**',
      'pi/**'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/main/**/*.ts', 'src/ndi/**/*.ts', 'src/saal/**/*.ts', 'src/preload/**/*.ts', 'tests/**/*.ts'],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Startstand: Regeln aus dem React-Compiler-Satz zunächst als Warnung.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/immutability': 'warn'
    }
  },
  {
    files: ['tools/**/*.{js,mjs,cjs}', '*.config.{ts,mjs}', 'electron.vite.config.ts'],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    // Läuft als AudioWorklet, nicht im Fenster.
    files: ['src/renderer/public/pult-sammler.js'],
    languageOptions: { globals: { ...globals.audioWorklet } }
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      // Die Byte-Order-Markierung in Vorlagen für Windows-Werkzeuge ist Absicht.
      'no-irregular-whitespace': ['error', { skipTemplates: true, skipStrings: true }],
      '@typescript-eslint/no-unused-expressions': ['error', { allowTernary: true, allowShortCircuit: true }],
      // Unbenutztes prüft bereits der TypeScript-Compiler (noUnusedLocals/-Parameters).
      '@typescript-eslint/no-unused-vars': 'off',
      'no-unused-vars': 'off'
    }
  }
)

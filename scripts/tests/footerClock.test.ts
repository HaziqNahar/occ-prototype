import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CommonFooterDom, CommonFooterSvg } from '../../src/components/LegacyScadaFooter'
import ScadaFooter from '../../src/components/ScadaFooter'

// The footer clock is not shown on the trainee monitors (Haziq, 11 Dec): the
// slot stays, empty and hidden, so nothing else in the footer moves.

const timeOrDate = /\d{2}:\d{2}:\d{2}|\d{2}\/\d{2}\/\d{4}|workstation time/i

for (const [name, markup] of [
  ['ScadaFooter', renderToStaticMarkup(createElement(ScadaFooter, { active: 'TRAFFIC', leftMode: 'Train', status: 'MNADZRULS' }))],
  ['ScadaFooter compact', renderToStaticMarkup(createElement(ScadaFooter, { active: 'TRAFFIC', compact: true, leftMode: 'FB No.', status: 'MNADZRULS' }))],
  ['CommonFooterDom', renderToStaticMarkup(createElement(CommonFooterDom, { active: 'TRAFFIC', leftMode: 'Train', status: 'MNADZRULS' }))],
] as const) {
  assert.doesNotMatch(markup, timeOrDate, `${name}: no time or date`)
  assert.match(markup, /class="scada-dom-clock scada-dom-clock--hidden"/, `${name}: the clock slot keeps its place`)
  assert.match(markup, /\[ TSR1 \] @ OCC/, `${name}: the rest of the footer stays`)
}

{
  const svg = renderToStaticMarkup(createElement('svg', null, createElement(CommonFooterSvg, { active: 'TRAFFIC', leftMode: 'Train', status: 'MNADZRULS' })))

  assert.doesNotMatch(svg, timeOrDate, 'SVG footer: no time or date')
  assert.match(svg, /\[ TSR1 \] @ OCC/)
}

// The slot is hidden, not removed: same box, nothing shifts.
const css = await readFile(new URL('../../src/styles/wave2.css', import.meta.url), 'utf8')

assert.match(css, /\.scada-dom-clock\.scada-dom-clock--hidden \{\s*visibility: hidden;/)

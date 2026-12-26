import assert from 'node:assert/strict'
import { openReviews } from './reviews.mjs'

// Issue 01: exercise the rendered policy independently of the scenario module.
const cases = [
  ['retry', 'Retain approval', '90%', '90%', '0', '0', 'evt-02'],
  ['later', 'Retain approval', '90%', '90%', '0', '0', 'Day 21'],
  ['small', 'Retain approval', '90%', '93%', '+6,000', '+3', 'adjust-1'],
  ['drift', 'Request review', '90%', '96%', '+12,000', '+6', 'adjust-1', 'adjust-2'],
  ['threshold', 'Request review', '79.9995%', '80.0005%', '+2', '+0.001', 'extra'],
  ['signed', 'Link a follow-up', '90%', '97.5%', '+15,000', '+7.5', 'evt-05'],
]

export async function compareUsage(pages, dir, snap) {
  const { records, close } = openReviews(dir)
  try {
    const saved = records()
    assert.equal(saved.length, 5)
    for (const page of pages) {
      const width = page.viewportSize().width
      await page.getByRole('link', { name: 'Compare usage' }).click()
      await page.waitForURL('**/compare')
      assert.deepEqual(records(), saved)
      for (const [id, advice, before, after, units, points, ...events] of cases) {
        const nav = page.getByRole('navigation', { name: 'Scenarios' })
        await page.getByRole('link', { name: 'Back to review' }).focus()
        const target = nav.locator(`a[href="/compare/${id}"]`)
        for (let i = 0; i < cases.length; i++) {
          await page.keyboard.press('Tab')
          if (await target.evaluate(el => el === document.activeElement)) break
        }
        assert(await target.evaluate(el => el === document.activeElement))
        await page.keyboard.press('Enter')
        await page.waitForURL(`**/compare/${id}`)
        assert.equal(await target.getAttribute('aria-current'), 'page')
        const article = page.getByRole('article')
        const text = await article.innerText()
        assert(text.includes(`Lab advice: ${advice}`), text)
        assert.equal(await article.getByText(`${units} projected units`, { exact: true }).count(), 1)
        assert.equal(await article.getByText(`${points} percentage points`, { exact: true }).count(), 1)
        assert(text.includes('$170,000 fixed offer'), text)
        const usage = article.getByRole('row', { name: /Utilization/ }).getByRole('cell')
        assert.deepEqual(await usage.allTextContents(), [before, after])
        const evidence = await article.getByRole('listitem').allTextContents()
        assert.equal(evidence.length, events.length)
        events.forEach((event, i) => assert(evidence[i].includes(event)))
        await snap(page, `lab-${id}-${width}`)
        assert.deepEqual(records(), saved)
        console.log({ width, id, advice, before, after, units, points, evidence, unchangedRows: saved.length })
      }
      const response = await page.request.get(new URL('/compare/missing', page.url()).href)
      assert.equal(response.status(), 404)
      assert.deepEqual(records(), saved)
      console.log({ width, unknownScenario: response.status() })
    }
  } finally {
    close()
  }
}

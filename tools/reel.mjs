// Rebuildable silent walkthrough. Use only frames from the preceding real browser test.
import { chromium } from 'playwright'
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
const steps = [
  [
    'desktop',
    'Would you approve $170,000?',
    'A seller wants to commit to 200,000 units. The raw forecast looks comfortable.',
    0,
  ],
  [
    'desktop',
    '60,000 units do not count.',
    'One 36,000-unit retry and 24,000 sandbox units inflated the observed total.',
    1,
  ],
  [
    'pending',
    'The corrected estimate falls to 180,000.',
    'At a 15% discount, the seller needs a reviewer. The reviewer opens version 2.',
    0,
  ],
  [
    'mobile-late',
    'New evidence arrives.',
    'A second session records 10,000 units from day 18. The price stays fixed.',
    2,
  ],
  [
    'stale',
    'The old approval fails.',
    'The first session tries to approve version 2. The server rejects the stale write with HTTP 409.',
    0,
  ],
  [
    'compare',
    'The reviewer can see why.',
    'Projected usage rose by 15,000 units. The seller checks the new evidence before resubmitting.',
    0,
  ],
  [
    'resubmitted',
    'The new decision is ready.',
    'Version 4 binds the same $170,000 offer to the corrected usage estimate.',
    0,
  ],
  [
    'restart',
    'One saved approval survives.',
    'Replaying the delivery adds no decision. After a server restart, version 5 is still approved.',
    1,
  ],
]
const dir = mkdtempSync(resolve('artifacts', 'reel-'))
const browser = await chromium.launch({ executablePath: process.env.FD_CHROMIUM || undefined })
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  for (const [i, [asset, title, body, placement]] of steps.entries()) {
    const src =
      'data:image/png;base64,' + readFileSync('artifacts/' + asset + '.png').toString('base64')
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#10203a;color:#fff;font:25px/1.35 system-ui}
    header{display:flex;justify-content:space-between;font-size:20px;font-weight:600;color:#93e5d6;letter-spacing:2px}
    main{padding:42px 64px 0}h1{font-size:52px;line-height:1.04;letter-spacing:-1.6px;margin:26px 0 14px}
    p{margin:0 0 30px;color:#dfebff;font-size:24px}
    figure{background:#f5f7fb;position:absolute;top:244px;bottom:40px;left:64px;right:64px;overflow:hidden;border-radius:20px;margin:0}
    img{position:absolute;left:50%;transform:translateX(-50%);width:1420px}
    .f0{top:-66px}.f1{bottom:-53px}.f2{width:505px;top:-75px;box-shadow:0 10px 24px #17243c24}
    footer{position:fixed;bottom:0;height:7px;left:0;background:#6be0c4}
    </style><main><header><span>FORECAST DESK  /  SYNTHETIC DEMO</span><span>0${i + 1}  /  08</span></header><h1>${title}</h1><p>${body}</p>
    <figure><img src="${src}" class="f${placement}"></figure></main><footer style="width:${((i + 1) * 100) / steps.length}%"></footer>`)
    await page.locator('img').evaluate((i) => i.decode())
    await page.screenshot({ path: join(dir, i + '.png') })
  }
  writeFileSync(
    join(dir, 'frames.txt'),
    steps.map((_, i) => "file '" + i + ".png'\nduration 6\n").join('') + "file '7.png'\n",
  )
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'concat',
    '-safe',
    '1',
    '-i',
    join(dir, 'frames.txt'),
    '-vf',
    'fps=24,format=yuv420p',
    '-t',
    '48',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-threads',
    '3',
    '-crf',
    '16',
    '-movflags',
    '+faststart',
    'artifacts/Forecast-Desk-demo.mp4',
  ])
  console.log('Saved artifacts/Forecast-Desk-demo.mp4')
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}

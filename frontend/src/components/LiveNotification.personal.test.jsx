// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { GlanceNotification, buttonWords } from './LiveGlance.jsx'
import { sampleLive } from '../lib/live-samples.js'
import { glanceView, normalizeGlance } from '../lib/live-glance.js'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const S = { unit: 'kg', restSec: 90, effort: 'none', lang: 'en', workouts: [], routines: [], exWeights: {} }
describe('personal Android notification', () => {
  it.each(['strength', 'rest', 'done'])('renders %s information without actions', phase => {
    const now = Date.now()
    const live = sampleLive(S, phase, { glance: normalizeGlance({ buttons: { adjust: true, nextEx: true, pause: true, addRest: true } }), now })
    const view = glanceView(live.attributes, live.state, 'android', now)
    const html = renderToStaticMarkup(<GlanceNotification view={view} live={live} now={now} />)
    expect(html).toContain('gl-and-title')
    expect(html).not.toContain('gl-and-acts')
    expect(buttonWords(view, live, 'android')).toEqual([])
    if (phase === 'rest') {
      expect(view.clock).toBeTruthy()
      expect(html).toContain('gl-and-clock')
    }
  })
  it('keeps native countdown/open/promotion construction and gates all action producers', () => {
    const java = read('../../android/app/src/main/java/ch/duartesantos/opengym/WorkoutNotification.java')
    const rest = read('../../android/app/src/main/java/ch/duartesantos/opengym/RestAlert.java')
    const xml = read('../../android/app/src/main/res/layout/rest_countdown_big.xml')
    expect(java).toContain('return !"personal".equals(BuildConfig.CHANNEL);')
    expect(java).toContain('if (actionsEnabled() && cur != null)')
    expect(java).toMatch(/if \(actionsEnabled\(\)\) \{\s+for \(String k : WorkoutCard.buttons/)
    expect(java).toMatch(/if \(actionsEnabled\(\)\) \{\s+b.addAction\(new Notification.Action.Builder/)
    expect(java).toContain('.setContentIntent(openWorkout(ctx))')
    expect(java).toContain('extra.putBoolean(EXTRA_PROMOTE, true)')
    expect(java).toContain('setChronometerCountDown(true)')
    expect(rest).toContain('if (WorkoutNotification.actionsEnabled())')
    expect(rest).toContain('expanded.setViewVisibility(R.id.rest_actions, View.GONE)')
    expect(rest).toContain('.setContentIntent(openApp(ctx))')
    expect(xml).toContain('android:id="@+id/rest_actions"')
  })
})

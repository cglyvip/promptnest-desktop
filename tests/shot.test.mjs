import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameRatio, makeShot, nextShot, compose, inspectShot, estimate, toLibrary } from '../src/shot.mjs'
import { isDocument } from '../src/domain.mjs'
import { makeBackup, parseBackup, createWorkspace } from '../src/workspace.mjs'
import { stageDocuments } from '../src/replica.mjs'

test('Generated media uses the nearest supported studio ratio for the actual frame', () => {
  for (const [width, height, ratio] of [[1024, 1536, '2:3'], [1536, 1024, '3:2'], [1024, 1024, '1:1'],
    [720, 1280, '9:16'], [1280, 720, '16:9'], [640, 480, '4:3'], [768, 1024, '3:4'], [2560, 1080, '21:9']]) {
    assert.equal(frameRatio({ width, height }), ratio)
  }
})

test('presets isolate negative prompts and match segment timing', () => {
  for (const template of ['portrait', 'product', 'landscape']) {
    const shot = makeShot(template)
    const image = compose(shot)
    assert.ok(image.positive.includes(shot.layout))
    assert.ok(!image.positive.includes(shot.videoNegative))
    assert.deepEqual(inspectShot(shot), { notes: [], errors: [] })
    const movie = { ...shot, stage: 1, duration: '8' }
    const text = compose(movie)
    assert.match(text.positive, /0–1.2 秒/)
    assert.match(text.positive, /1.2–6.8 秒/)
    assert.match(text.positive, /6.8–8 秒/)
    assert.ok(text.positive.includes(shot.action))
    assert.ok(!text.positive.includes(shot.nextAction))
    assert.equal(text.negative, shot.videoNegative)
    assert.ok(!text.positive.includes(shot.videoNegative))
    const linked = nextShot({ ...movie, stage: 2, last: { width: 1080, height: 1920, hash: 'different' } }, 2)
    assert.equal(linked.first.hash, 'different')
    assert.equal(linked.last, null)
    assert.equal(linked.start, movie.end)
    assert.equal(linked.action, movie.nextAction)
    assert.ok(compose(linked).target.includes(movie.nextEnd))
    assert.equal(linked.locks, movie.locks)
  }
})

test('manual cost, inconsistent camera, duplicates, ratio, missing fields and template markers', () => {
  const blank = makeShot('blank')
  assert.ok(inspectShot(blank).errors[0].includes('主体'))
  assert.equal(estimate(blank).total, null)
  const shot = { ...makeShot(), stage: 2, action: '镜头推近{{主体}}，然后切到远景，随后转身',
    duration: '', firstPrice: '0.1', images: '3', clipPrice: '12', clips: '2', cap: '20',
    first: { width: 1920, height: 1080, hash: 'same' }, last: { width: 1920, height: 1080, hash: 'same' } }
  assert.deepEqual(estimate(shot), { total: 24.3, exceeded: true })
  const { notes, errors } = inspectShot(shot)
  for (const term of ['完全相同', '多个动作', '固定镜头', '预算', '切换场景']) assert.ok(notes.some(text => text.includes(term)), term)
  for (const term of ['首帧比例', '尾帧比例', '时长', '变量']) assert.ok(errors.some(text => text.includes(term)), term)
  assert.equal(estimate({ ...shot, images: '0', firstPrice: '' }).total, 24)
  assert.equal(estimate({ ...shot, clips: '-1' }).total, null)
})

test('archive contains only text, retains older versions, and round-trips in full backup', () => {
  const shot = { ...makeShot(), stage: 2, first: { hash: 'private-frame', name: 'private-example.png' } }
  const v1 = toLibrary(shot)
  const v2 = toLibrary({ ...shot, action: '站定后左肩稍微向下放松' }, v1)
  assert.equal(isDocument(v2), true)
  assert.equal(v2.history.length, 1)
  assert.ok(v2.content.includes('左肩稍微向下放松'))
  const state = createWorkspace({ examples: false })
  state.replica = stageDocuments(state.replica, [v2])
  const text = JSON.stringify(makeBackup(state))
  assert.ok(!text.includes('private-'))
  assert.deepEqual(parseBackup(text).documents, [v2])
})
